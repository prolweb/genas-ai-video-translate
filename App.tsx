import React, { useState, useRef, useEffect } from 'react';
import { Header } from './components/Header';
import { Button } from './components/Button';
import { InputMode, TargetLanguage, TranslationState, VideoFile, TranslationSegment, GeminiVoice } from './types';
import { translateVideoFile, translateYoutubeUrl, generateSpeechWithGemini } from './services/geminiService';
import { UploadCloud, Link as LinkIcon, AlertCircle, ExternalLink, Languages, Play, Clock, Download, Volume2, VolumeX, FileText, Mic2, Sparkles, Sliders, AlertTriangle } from 'lucide-react';

// Helper to parse "MM:SS" to seconds
const parseTime = (timeStr: string): number => {
  if (!timeStr) return 0;
  const parts = timeStr.split(':').map(Number);
  if (parts.length === 2) {
    return parts[0] * 60 + parts[1];
  }
  if (parts.length === 3) {
    return parts[0] * 3600 + parts[1] * 60 + parts[2];
  }
  return 0;
};

// Helper to format timestamps for SRT (HH:MM:SS,ms)
const formatTimestampForSRT = (timeStr: string) => {
    const parts = timeStr.split(':').map(Number);
    let h = 0, m = 0, s = 0;
    if (parts.length === 2) { m = parts[0]; s = parts[1]; }
    else if (parts.length === 3) { h = parts[0]; m = parts[1]; s = parts[2]; }
    
    const hh = h.toString().padStart(2, '0');
    const mm = m.toString().padStart(2, '0');
    const ss = s.toString().padStart(2, '0');
    return `${hh}:${mm}:${ss},000`;
};

// --- AUDIO UTILS FOR GEMINI TTS (PCM Decoding) ---

function base64ToUint8Array(base64: string) {
  const binaryString = atob(base64);
  const len = binaryString.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  return bytes;
}

async function decodeAudioData(
  data: Uint8Array,
  ctx: AudioContext,
  sampleRate: number = 24000,
  numChannels: number = 1
): Promise<AudioBuffer> {
  // Gemini sends raw PCM (Int16)
  const dataInt16 = new Int16Array(data.buffer);
  const frameCount = dataInt16.length / numChannels;
  const buffer = ctx.createBuffer(numChannels, frameCount, sampleRate);

  for (let channel = 0; channel < numChannels; channel++) {
    const channelData = buffer.getChannelData(channel);
    for (let i = 0; i < frameCount; i++) {
      // Convert Int16 to Float32 [-1.0, 1.0]
      channelData[i] = dataInt16[i * numChannels + channel] / 32768.0;
    }
  }
  return buffer;
}

// --------------------------------------------------

const getYoutubeId = (url: string) => {
  if (!url) return null;
  const regExp = /(?:https?:\/\/)?(?:www\.)?(?:youtube\.com\/(?:[^\/\n\s]+\/\S+\/|(?:v|e(?:mbed)?)\/|\S*?[?&]v=)|youtu\.be\/)([a-zA-Z0-9_-]{11})/;
  const match = url.match(regExp);
  return match ? match[1] : null;
};

const App: React.FC = () => {
  const [mode, setMode] = useState<InputMode>(InputMode.FILE);
  const [url, setUrl] = useState('');
  const [videoFile, setVideoFile] = useState<VideoFile | null>(null);
  const [targetLang, setTargetLang] = useState<TargetLanguage>(TargetLanguage.PORTUGUESE);
  const [state, setState] = useState<TranslationState>({
    isLoading: false,
    result: null,
    error: null,
    groundingUrls: null
  });
  const [statusMessage, setStatusMessage] = useState<string>('');
  
  // Video Sync & Dubbing State
  const [currentTime, setCurrentTime] = useState(0);
  const [isDubbingEnabled, setIsDubbingEnabled] = useState(false);
  const [lastSpokenIndex, setLastSpokenIndex] = useState<number>(-1);
  const [selectedVoice, setSelectedVoice] = useState<GeminiVoice>(GeminiVoice.Kore);
  const [backgroundVolume, setBackgroundVolume] = useState<number>(0.15); // Default 15% volume for "ducking"
  const [audioCache] = useState<Map<string, AudioBuffer>>(new Map());
  const [isSynthesizing, setIsSynthesizing] = useState(false);
  
  // Fallback state for Quota Limits
  const [isFallbackMode, setIsFallbackMode] = useState(false);
  
  const videoRef = useRef<HTMLVideoElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const currentSourceRef = useRef<AudioBufferSourceNode | null>(null);
  const gainNodeRef = useRef<GainNode | null>(null);

  // Initialize browser voices on mount
  useEffect(() => {
    const loadVoices = () => { window.speechSynthesis.getVoices(); };
    loadVoices();
    window.speechSynthesis.onvoiceschanged = loadVoices;
    return () => { window.speechSynthesis.onvoiceschanged = null; };
  }, []);

  // Initialize Audio Context on user interaction (Play)
  const initAudioContext = () => {
    if (!audioContextRef.current) {
      const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
      audioContextRef.current = new AudioContextClass({ sampleRate: 24000 });
      // Create a master gain node for the TTS
      gainNodeRef.current = audioContextRef.current.createGain();
      gainNodeRef.current.connect(audioContextRef.current.destination);
    }
    if (audioContextRef.current.state === 'suspended') {
      audioContextRef.current.resume();
    }
  };

  // Reset dubbing state when translation result changes (Fix for "English playing again")
  useEffect(() => {
    if (state.result) {
      setLastSpokenIndex(-1);
      audioCache.clear();
      setIsFallbackMode(false);
      // Optional: Auto-enable dubbing if successful translation
      // setIsDubbingEnabled(true);
    }
  }, [state.result, audioCache]);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files[0]) {
      const file = e.target.files[0];
      const previewUrl = URL.createObjectURL(file);
      setVideoFile({ file, previewUrl });
      setState(prev => ({ ...prev, error: null, result: null }));
    }
  };

  const handleTranslate = async () => {
    setState({ isLoading: true, result: null, error: null, groundingUrls: null });
    setStatusMessage('Initializing Gemini Agent...');
    
    // Reset state explicitly
    audioCache.clear();
    setLastSpokenIndex(-1);
    setIsFallbackMode(false);
    
    try {
      if (mode === InputMode.FILE) {
        if (!videoFile) throw new Error("Please select a video file first.");
        
        const response = await translateVideoFile(
          videoFile.file, 
          targetLang, 
          (msg) => setStatusMessage(msg)
        );
        setState(prev => ({ ...prev, result: response.segments }));
      } else {
        if (!url) throw new Error("Please enter a YouTube URL.");
        const videoId = getYoutubeId(url);
        if (!videoId) throw new Error("Invalid YouTube URL. Please use a standard video link.");

        setStatusMessage('Searching web for video context...');
        
        const response = await translateYoutubeUrl(url, targetLang);
        setState(prev => ({ 
          ...prev, 
          result: response.text,
          groundingUrls: response.groundingUrls
        }));
      }
    } catch (err: any) {
      setState(prev => ({ ...prev, error: err.message || "An unexpected error occurred." }));
    } finally {
      setState(prev => ({ ...prev, isLoading: false }));
      setStatusMessage('');
    }
  };

  const playAudioBuffer = (buffer: AudioBuffer) => {
    if (!audioContextRef.current || !gainNodeRef.current) return;
    
    // Gentle fade out of previous source to avoid clicking/choppiness
    if (currentSourceRef.current) {
      try { 
        const oldSource = currentSourceRef.current;
        // Check if gain is accessible, otherwise just stop
        oldSource.stop();
      } catch(e) {}
    }

    const source = audioContextRef.current.createBufferSource();
    source.buffer = buffer;
    source.connect(gainNodeRef.current);
    source.start();
    currentSourceRef.current = source;
  };

  const speakNativeBrowser = (text: string) => {
    // Cancel any previous browser speech
    window.speechSynthesis.cancel();
    
    // Stop any WebAudio/Gemini speech
    if (currentSourceRef.current) {
      try { currentSourceRef.current.stop(); } catch(e) {}
    }

    const utterance = new SpeechSynthesisUtterance(text);
    
    // Simple language mapping
    const langMap: Record<string, string> = {
      [TargetLanguage.PORTUGUESE]: 'pt-BR',
      [TargetLanguage.ENGLISH]: 'en-US',
      [TargetLanguage.SPANISH]: 'es-ES',
      [TargetLanguage.FRENCH]: 'fr-FR',
      [TargetLanguage.GERMAN]: 'de-DE',
      [TargetLanguage.JAPANESE]: 'ja-JP',
      [TargetLanguage.CHINESE]: 'zh-CN',
    };
    
    utterance.lang = langMap[targetLang] || 'en-US';
    
    // Try to find a matching voice if possible (optional refinement)
    const voices = window.speechSynthesis.getVoices();
    const matchingVoice = voices.find(v => v.lang.startsWith(utterance.lang));
    if (matchingVoice) utterance.voice = matchingVoice;

    utterance.rate = 1.1;
    utterance.volume = 1.0;
    
    window.speechSynthesis.speak(utterance);
  };

  const speakSegment = async (text: string, index: number) => {
    if (!isDubbingEnabled) return;

    // Fast-path: Fallback mode active
    if (isFallbackMode) {
      speakNativeBrowser(text);
      return;
    }

    initAudioContext();
    if (!audioContextRef.current) return;

    const cacheKey = `${selectedVoice}-${index}`;

    // 1. Check Cache
    if (audioCache.has(cacheKey)) {
      playAudioBuffer(audioCache.get(cacheKey)!);
      return;
    }

    // 2. Fetch from Gemini
    try {
      setIsSynthesizing(true);
      const base64Data = await generateSpeechWithGemini(text, selectedVoice);
      const rawBytes = base64ToUint8Array(base64Data);
      const audioBuffer = await decodeAudioData(rawBytes, audioContextRef.current);
      
      // Cache it
      audioCache.set(cacheKey, audioBuffer);
      
      // Play it
      playAudioBuffer(audioBuffer);
    } catch (error: any) {
      console.error("Failed to synthesize speech", error);
      
      // Detect Quota errors (429)
      const errStr = JSON.stringify(error) + String(error);
      if (errStr.includes('429') || errStr.includes('RESOURCE_EXHAUSTED')) {
        console.warn("Gemini TTS Quota exceeded. Switching to Browser Fallback.");
        setIsFallbackMode(true);
        speakNativeBrowser(text);
      }
    } finally {
      setIsSynthesizing(false);
    }
  };

  const handleTimeUpdate = () => {
    if (videoRef.current) {
      const time = videoRef.current.currentTime;
      setCurrentTime(time);

      // Dubbing Logic
      if (isDubbingEnabled && Array.isArray(state.result)) {
        const activeIndex = state.result.findIndex(seg => {
          const start = parseTime(seg.startTime);
          const end = parseTime(seg.endTime);
          return time >= start && time < end;
        });

        // Trigger only when entering a NEW segment
        if (activeIndex !== -1 && activeIndex !== lastSpokenIndex) {
          setLastSpokenIndex(activeIndex);
          
          if (!videoRef.current.paused) {
             speakSegment(state.result[activeIndex].text, activeIndex);
          }
        }
      }
    }
  };

  // Manage video volume based on dubbing state (AUDIO DUCKING)
  useEffect(() => {
    if (videoRef.current) {
      if (isDubbingEnabled) {
        // "Duck" the audio: lower volume but don't mute
        videoRef.current.volume = backgroundVolume;
        videoRef.current.muted = false; 
      } else {
        // Restore full volume
        videoRef.current.volume = 1.0;
        videoRef.current.muted = false;
      }
    }
    
    // Stop TTS audio if disabled
    if (!isDubbingEnabled) {
      if (currentSourceRef.current) {
        try { currentSourceRef.current.stop(); } catch(e) {}
      }
      window.speechSynthesis.cancel();
    }
  }, [isDubbingEnabled, backgroundVolume]);

  const jumpToTime = (timeStr: string) => {
    const seconds = parseTime(timeStr);
    if (videoRef.current) {
      videoRef.current.currentTime = seconds;
      videoRef.current.play();
      initAudioContext();
    }
  };

  // Download SRT Function
  const handleDownloadSRT = () => {
    if (!Array.isArray(state.result)) return;

    const srtContent = state.result.map((seg, index) => {
      return `${index + 1}\n${formatTimestampForSRT(seg.startTime)} --> ${formatTimestampForSRT(seg.endTime)}\n${seg.text}\n`;
    }).join('\n');

    const blob = new Blob([srtContent], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `translation_${targetLang}.srt`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  // Auto-scroll to active segment
  useEffect(() => {
    if (Array.isArray(state.result)) {
      const activeIndex = state.result.findIndex(seg => {
        const start = parseTime(seg.startTime);
        const end = parseTime(seg.endTime);
        return currentTime >= start && currentTime < end;
      });

      if (activeIndex !== -1 && scrollRef.current) {
         const activeElement = scrollRef.current.children[activeIndex] as HTMLElement;
         if (activeElement) {
           activeElement.scrollIntoView({ behavior: 'smooth', block: 'center' });
         }
      }
    }
  }, [currentTime, state.result]);

  const youtubeId = getYoutubeId(url);

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 selection:bg-indigo-500/30">
      <Header />

      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        
        {/* TOP SECTION: VIDEO PLAYER */}
        <div className="mb-8 grid grid-cols-1 lg:grid-cols-3 gap-8">
          <div className="lg:col-span-2 space-y-4">
             <div className="aspect-video bg-black rounded-xl overflow-hidden shadow-2xl border border-slate-800 relative group">
               {mode === InputMode.FILE && videoFile ? (
                 <video 
                   ref={videoRef}
                   src={videoFile.previewUrl} 
                   controls 
                   playsInline
                   className="w-full h-full object-contain"
                   onTimeUpdate={handleTimeUpdate}
                   onPlay={initAudioContext}
                 />
               ) : mode === InputMode.URL && youtubeId ? (
                 <iframe 
                   className="w-full h-full"
                   src={`https://www.youtube.com/embed/${youtubeId}?origin=${typeof window !== 'undefined' ? window.location.origin : ''}`}
                   title="YouTube video player"
                   allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                   allowFullScreen
                 />
               ) : (
                 <div className="w-full h-full flex flex-col items-center justify-center text-slate-600 bg-slate-900/50">
                    <VideoPlaceholder mode={mode} />
                 </div>
               )}
               
               {/* DUBBING INDICATOR OVERLAY */}
               {isDubbingEnabled && mode === InputMode.FILE && videoFile && (
                 <div className="absolute top-4 right-4 flex flex-col items-end gap-2 pointer-events-none">
                    <div className={`backdrop-blur-md px-3 py-1.5 rounded-full border flex items-center gap-2 animate-pulse ${
                      isFallbackMode 
                      ? 'bg-amber-900/60 border-amber-500/50' 
                      : 'bg-black/60 border-indigo-500/30'
                    }`}>
                        {isFallbackMode ? (
                          <AlertTriangle className="w-4 h-4 text-amber-400" />
                        ) : (
                          <Volume2 className="w-4 h-4 text-indigo-400" />
                        )}
                        <span className={`text-xs font-bold ${isFallbackMode ? 'text-amber-100' : 'text-indigo-100'}`}>
                          {isFallbackMode ? 'Basic Voice (Quota Exceeded)' : 'AI Voice Active'}
                        </span>
                    </div>
                    {isSynthesizing && !isFallbackMode && (
                       <div className="bg-indigo-600/80 backdrop-blur-md px-3 py-1 rounded-full text-[10px] text-white">
                         Generating Audio...
                       </div>
                    )}
                 </div>
               )}
             </div>
             
             {/* CONFIGURATION BAR */}
             <div className="bg-slate-900/50 p-4 rounded-xl border border-slate-800 flex flex-col sm:flex-row items-center gap-4 justify-between">
                <div className="flex items-center gap-3 w-full sm:w-auto">
                  <div className="bg-slate-800 p-1 rounded-lg flex border border-slate-700">
                    <button
                      onClick={() => setMode(InputMode.FILE)}
                      className={`px-3 py-1.5 rounded-md text-sm font-medium transition-all ${mode === InputMode.FILE ? 'bg-indigo-600 text-white shadow' : 'text-slate-400 hover:text-white'}`}
                    >
                      File Upload
                    </button>
                    <button
                      onClick={() => setMode(InputMode.URL)}
                      className={`px-3 py-1.5 rounded-md text-sm font-medium transition-all ${mode === InputMode.URL ? 'bg-indigo-600 text-white shadow' : 'text-slate-400 hover:text-white'}`}
                    >
                      YouTube URL
                    </button>
                  </div>
                  
                  <select 
                    value={targetLang}
                    onChange={(e) => setTargetLang(e.target.value as TargetLanguage)}
                    className="bg-slate-800 border border-slate-700 rounded-lg px-3 py-1.5 text-sm text-white focus:ring-2 focus:ring-indigo-500 outline-none w-full sm:w-auto"
                  >
                    {Object.values(TargetLanguage).map((lang) => (
                      <option key={lang} value={lang}>{lang}</option>
                    ))}
                  </select>
                </div>

                <div className="flex items-center gap-2 w-full sm:w-auto flex-1 justify-end">
                  {mode === InputMode.FILE ? (
                    <div className="w-full sm:max-w-xs relative">
                      <input type="file" accept="video/*" onChange={handleFileChange} className="absolute inset-0 w-full opacity-0 cursor-pointer" />
                      <Button variant="secondary" className="w-full text-sm py-1.5 truncate">
                        {videoFile ? videoFile.file.name : 'Select Video File'}
                      </Button>
                    </div>
                  ) : (
                    <div className="w-full sm:max-w-md">
                       <input
                        type="url"
                        placeholder="Paste YouTube URL..."
                        value={url}
                        onChange={(e) => setUrl(e.target.value)}
                        className="w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-1.5 text-sm text-white focus:ring-2 focus:ring-indigo-500 outline-none"
                      />
                    </div>
                  )}

                  <Button 
                    onClick={handleTranslate} 
                    isLoading={state.isLoading}
                    disabled={mode === InputMode.FILE ? !videoFile : !url}
                    className="px-6 py-1.5 whitespace-nowrap"
                  >
                    Translate
                  </Button>
                </div>
             </div>
             
             {/* DUBBING & DOWNLOAD CONTROLS (Only visible after translation) */}
             {Array.isArray(state.result) && mode === InputMode.FILE && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {/* DUBBING CARD */}
                  <div className={`p-4 rounded-xl border transition-all ${
                      isDubbingEnabled 
                        ? (isFallbackMode ? 'bg-amber-900/10 border-amber-500/30' : 'bg-indigo-600/10 border-indigo-500/30')
                        : 'bg-slate-900/50 border-slate-800'
                    }`}>
                    <div className="flex items-start justify-between mb-3">
                      <div className="flex items-center gap-3">
                         <div className={`p-2 rounded-full ${
                             isDubbingEnabled 
                               ? (isFallbackMode ? 'bg-amber-600 text-white' : 'bg-indigo-500 text-white')
                               : 'bg-slate-700 text-slate-400'
                           }`}>
                           {isDubbingEnabled ? <Sparkles className="w-5 h-5" /> : <VolumeX className="w-5 h-5" />}
                         </div>
                         <div>
                            <h4 className="font-semibold text-sm text-slate-200">
                                {isFallbackMode ? 'Standard Dubbing (Fallback)' : 'Gemini High-Quality Dubbing'}
                            </h4>
                            <p className="text-xs text-slate-400">
                                {isFallbackMode ? 'Using browser voice due to high traffic' : 'Human-like AI Voice'}
                            </p>
                         </div>
                      </div>
                      <div className="relative inline-flex h-6 w-11 items-center rounded-full bg-slate-700 transition-colors cursor-pointer" onClick={() => setIsDubbingEnabled(!isDubbingEnabled)}>
                        <span className={`${
                            isDubbingEnabled 
                                ? (isFallbackMode ? 'translate-x-6 bg-amber-400' : 'translate-x-6 bg-indigo-400')
                                : 'translate-x-1 bg-slate-400'
                        } inline-block h-4 w-4 transform rounded-full transition-transform`}/>
                      </div>
                    </div>

                    {isDubbingEnabled && (
                      <div className="mt-3 pt-3 border-t border-slate-800/50 space-y-4">
                        {/* Voice Selection */}
                        <div className={isFallbackMode ? 'opacity-50 pointer-events-none grayscale' : ''}>
                          <label className="text-xs text-slate-400 mb-1.5 block flex items-center gap-1">
                            <Mic2 className="w-3 h-3" /> Select AI Voice
                          </label>
                          <select 
                            value={selectedVoice}
                            onChange={(e) => {
                               setSelectedVoice(e.target.value as GeminiVoice);
                               audioCache.clear(); // Clear cache when voice changes
                            }}
                            className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-xs text-slate-200 focus:ring-1 focus:ring-indigo-500 outline-none"
                          >
                            {Object.values(GeminiVoice).map((voice) => (
                              <option key={voice} value={voice}>{voice}</option>
                            ))}
                          </select>
                        </div>

                        {/* Audio Mixing / Ducking Control */}
                        <div>
                           <label className="text-xs text-slate-400 mb-1.5 block flex items-center gap-1 justify-between">
                             <div className="flex items-center gap-1">
                               <Sliders className="w-3 h-3" /> Background Volume (Original)
                             </div>
                             <span className="text-indigo-400 font-mono">{Math.round(backgroundVolume * 100)}%</span>
                           </label>
                           <input 
                              type="range" 
                              min="0" 
                              max="1" 
                              step="0.05"
                              value={backgroundVolume}
                              onChange={(e) => setBackgroundVolume(parseFloat(e.target.value))}
                              className="w-full h-1.5 bg-slate-700 rounded-lg appearance-none cursor-pointer accent-indigo-500"
                           />
                           <p className="text-[10px] text-slate-500 mt-1">
                             Controls original audio volume while AI voice speaks.
                           </p>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* DOWNLOAD CARD */}
                  <div 
                    onClick={handleDownloadSRT}
                    className="cursor-pointer p-4 rounded-xl border border-slate-800 bg-slate-900/50 hover:bg-slate-800 transition-all flex items-center justify-between"
                  >
                    <div className="flex items-center gap-3">
                      <div className="p-2 rounded-full bg-slate-700 text-slate-300">
                        <FileText className="w-5 h-5" />
                      </div>
                      <div>
                        <h4 className="font-semibold text-sm text-slate-200">Download Subtitles</h4>
                        <p className="text-xs text-slate-400">Save as .SRT file (Clean PT-BR)</p>
                      </div>
                    </div>
                    <Download className="w-5 h-5 text-slate-500" />
                  </div>
                </div>
             )}
          </div>

          {/* RIGHT COLUMN: TRANSCRIPT / RESULTS */}
          <div className="bg-slate-900/40 rounded-xl border border-slate-800/50 flex flex-col h-[500px] lg:h-auto overflow-hidden relative shadow-lg">
             <div className="p-4 border-b border-slate-800 bg-slate-900/80 backdrop-blur flex justify-between items-center sticky top-0 z-10">
               <h3 className="font-semibold flex items-center gap-2">
                 <Languages className="text-indigo-400 w-4 h-4" />
                 {state.isLoading ? 'Translating...' : 'Translation'}
               </h3>
               {Array.isArray(state.result) && (
                 <span className="text-xs text-slate-300 bg-slate-800 border border-slate-700 px-2 py-0.5 rounded-full">
                    {state.result.length} segments
                 </span>
               )}
             </div>

             <div className="flex-1 overflow-y-auto p-4 custom-scrollbar" ref={scrollRef}>
                {state.error ? (
                  <div className="text-center text-red-400 p-8 flex flex-col items-center">
                    <AlertCircle className="w-10 h-10 mb-3 opacity-80" />
                    <p className="font-medium text-sm">{state.error}</p>
                    <p className="text-xs mt-2 opacity-60">Try checking the URL or refreshing the page.</p>
                  </div>
                ) : state.isLoading ? (
                  <div className="flex flex-col items-center justify-center h-full space-y-6 text-slate-500 animate-pulse p-8">
                    <div className="w-16 h-16 rounded-full bg-slate-800 border border-slate-700/50"></div>
                    <div className="space-y-2 w-full max-w-xs">
                      <div className="h-3 bg-slate-800 rounded w-full"></div>
                      <div className="h-3 bg-slate-800 rounded w-5/6 mx-auto"></div>
                      <div className="h-3 bg-slate-800 rounded w-4/6 mx-auto"></div>
                    </div>
                    <p className="text-sm text-indigo-400 font-medium bg-indigo-500/10 px-3 py-1 rounded-full">{statusMessage}</p>
                  </div>
                ) : Array.isArray(state.result) ? (
                  // RENDER SYNCHRONIZED TRANSCRIPT
                  <div className="space-y-3">
                    {state.result.map((segment, idx) => {
                      const isActive = (() => {
                        const start = parseTime(segment.startTime);
                        const end = parseTime(segment.endTime);
                        return currentTime >= start && currentTime < end;
                      })();

                      return (
                        <div 
                          key={idx}
                          onClick={() => jumpToTime(segment.startTime)}
                          className={`p-3 rounded-lg transition-all cursor-pointer border relative group ${
                            isActive 
                              ? 'bg-indigo-500/10 border-indigo-500/50 shadow-md' 
                              : 'bg-slate-800/30 border-transparent hover:bg-slate-800 hover:border-slate-700'
                          }`}
                        >
                          <div className="flex items-center justify-between mb-1.5">
                             <div className="flex items-center gap-2">
                               <Clock className={`w-3 h-3 ${isActive ? 'text-indigo-400' : 'text-slate-500'}`} />
                               <span className={`text-xs font-mono font-medium ${isActive ? 'text-indigo-300' : 'text-slate-500 group-hover:text-slate-400'}`}>
                                 {segment.startTime}
                               </span>
                             </div>
                             {isActive && (
                               <span className="flex h-2 w-2">
                                 <span className="animate-ping absolute inline-flex h-2 w-2 rounded-full bg-indigo-400 opacity-75"></span>
                                 <span className="relative inline-flex rounded-full h-2 w-2 bg-indigo-500"></span>
                               </span>
                             )}
                          </div>
                          <p className={`text-sm leading-relaxed ${isActive ? 'text-slate-100' : 'text-slate-400 group-hover:text-slate-300'}`}>
                            {segment.text}
                          </p>
                        </div>
                      );
                    })}
                  </div>
                ) : typeof state.result === 'string' ? (
                  // RENDER TEXT SUMMARY (URL MODE)
                  <div className="prose prose-invert prose-sm max-w-none">
                    <div className="bg-slate-800/50 border border-slate-700 p-4 rounded-xl mb-6">
                      <div className="flex items-center gap-2 text-indigo-400 mb-2">
                        <FileText className="w-4 h-4" />
                        <span className="text-xs font-bold uppercase tracking-wider">Content Summary</span>
                      </div>
                      <div className="space-y-2">
                        {state.result.split('\n').map((line, i) => (
                          <p key={i} className="text-slate-300 leading-relaxed text-sm">{line}</p>
                        ))}
                      </div>
                    </div>
                    
                     {state.groundingUrls && state.groundingUrls.length > 0 && (
                       <div className="pt-4 border-t border-slate-800">
                         <h4 className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-3">Sources & References</h4>
                         <div className="grid gap-2">
                           {state.groundingUrls.map((source, idx) => (
                             <a 
                               key={idx}
                               href={source.uri} 
                               target="_blank" 
                               rel="noreferrer" 
                               className="flex items-center justify-between p-2 rounded-lg bg-slate-800/30 hover:bg-slate-800 border border-transparent hover:border-slate-700 transition-all group"
                             >
                               <div className="flex items-center gap-2 overflow-hidden">
                                 <ExternalLink className="w-3.5 h-3.5 text-slate-500 group-hover:text-indigo-400 flex-shrink-0" />
                                 <span className="text-xs text-slate-400 group-hover:text-slate-200 truncate">{source.title}</span>
                               </div>
                             </a>
                           ))}
                         </div>
                       </div>
                     )}
                  </div>
                ) : (
                  <div className="h-full flex flex-col items-center justify-center text-slate-700 opacity-70">
                    <div className="p-4 rounded-full bg-slate-900 mb-3">
                      <Languages className="w-6 h-6" />
                    </div>
                    <p className="text-sm font-medium">Ready to translate</p>
                  </div>
                )}
             </div>
          </div>

        </div>

      </main>
    </div>
  );
};

const VideoPlaceholder: React.FC<{mode: InputMode}> = ({ mode }) => (
  <div className="flex flex-col items-center gap-4 animate-in fade-in zoom-in duration-300">
    <div className="w-20 h-20 rounded-full bg-slate-800/80 flex items-center justify-center border border-slate-700 shadow-xl">
      {mode === InputMode.FILE ? <UploadCloud className="w-8 h-8 text-indigo-400" /> : <Play className="w-8 h-8 text-red-500" />}
    </div>
    <div className="text-center space-y-1">
      <p className="font-medium text-slate-300 text-lg">
        {mode === InputMode.FILE ? "Upload Video" : "Enter YouTube URL"}
      </p>
      <p className="text-xs text-slate-500 max-w-[200px] mx-auto">
        {mode === InputMode.FILE 
          ? "Upload a file to enable synchronized captions and translation." 
          : "Paste a link to view a summary and translation of the content."}
      </p>
    </div>
  </div>
);

export default App;