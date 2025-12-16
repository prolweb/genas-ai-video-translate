import { GoogleGenAI, Type, Modality } from "@google/genai";
import { TargetLanguage, TranslationSegment, GeminiVoice } from "../types";

// Helper to convert File to Base64
const fileToGenerativePart = async (file: File): Promise<{ inlineData: { data: string; mimeType: string } }> => {
  const base64EncodedDataPromise = new Promise<string>((resolve) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = reader.result as string;
      resolve(result.split(',')[1]);
    };
    reader.readAsDataURL(file);
  });

  return {
    inlineData: {
      data: await base64EncodedDataPromise,
      mimeType: file.type,
    },
  };
};

export const translateVideoFile = async (
  file: File, 
  language: TargetLanguage,
  onProgress: (status: string) => void
): Promise<{ segments: TranslationSegment[] }> => {
  try {
    const ai = new GoogleGenAI({ apiKey: process.env.API_KEY });
    
    onProgress("Uploading video for analysis...");
    const videoPart = await fileToGenerativePart(file);

    onProgress("Generating synchronized transcript...");
    
    const response = await ai.models.generateContent({
      model: "gemini-2.5-flash",
      contents: {
        parts: [
          videoPart,
          {
            text: `Analyze the audio of this video and generate a synchronized translation.
            
            STRICT RULES:
            1. Translate the spoken content EXCLUSIVELY into ${language}.
            2. DO NOT include the original language text.
            3. Group short sentence fragments into complete, natural phrases to ensure smooth audio playback (avoid segments shorter than 2 seconds if possible).
            4. Adjust timestamps to fit the natural flow of the translated speech.
            
            Return the result as a JSON array of transcript segments.
            Each segment must have a 'startTime' (format MM:SS), 'endTime' (format MM:SS), and 'text' (the translated speech).`
          }
        ]
      },
      config: {
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              startTime: { type: Type.STRING },
              endTime: { type: Type.STRING },
              text: { type: Type.STRING }
            },
            required: ["startTime", "endTime", "text"]
          }
        }
      }
    });

    // Parse the JSON response
    const jsonStr = response.text || "[]";
    const segments = JSON.parse(jsonStr) as TranslationSegment[];

    return { segments };
  } catch (error: any) {
    console.error("Gemini API Error:", error);
    throw new Error(error.message || "Failed to process video file.");
  }
};

export const translateYoutubeUrl = async (
  url: string, 
  language: TargetLanguage
): Promise<{ text: string; groundingUrls: Array<{ title: string; uri: string }> }> => {
  try {
    const ai = new GoogleGenAI({ apiKey: process.env.API_KEY });

    const response = await ai.models.generateContent({
      model: "gemini-2.5-flash",
      contents: `I have a YouTube video URL: ${url}.
      Please perform a deep search to find the content or transcript.
      Translate the summary and key points EXCLUSIVELY into ${language}.
      Do not include the original language text.`,
      config: {
        tools: [{ googleSearch: {} }],
      },
    });

    const groundingChunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
    const groundingUrls = groundingChunks
      .map((chunk: any) => chunk.web)
      .filter((web: any) => web && web.uri && web.title)
      .map((web: any) => ({ title: web.title, uri: web.uri }));

    return { 
      text: response.text || "Could not retrieve information for this URL.",
      groundingUrls
    };

  } catch (error: any) {
    console.error("Gemini API Error:", error);
    throw new Error(error.message || "Failed to process URL.");
  }
};

export const generateSpeechWithGemini = async (text: string, voiceName: GeminiVoice): Promise<string> => {
  try {
    const ai = new GoogleGenAI({ apiKey: process.env.API_KEY });
    
    const response = await ai.models.generateContent({
      model: "gemini-2.5-flash-preview-tts",
      contents: [{ parts: [{ text }] }],
      config: {
        responseModalities: [Modality.AUDIO],
        speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName }
            },
        },
      },
    });

    const base64Audio = response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
    if (!base64Audio) throw new Error("No audio data returned");
    
    return base64Audio;
  } catch (error: any) {
    console.error("Gemini TTS Error:", error);
    throw error;
  }
};