export enum InputMode {
  URL = 'URL',
  FILE = 'FILE'
}

export enum TargetLanguage {
  PORTUGUESE = 'Portuguese',
  ENGLISH = 'English',
  SPANISH = 'Spanish',
  FRENCH = 'French',
  GERMAN = 'German',
  JAPANESE = 'Japanese',
  CHINESE = 'Chinese (Simplified)'
}

export enum GeminiVoice {
  Kore = 'Kore',
  Puck = 'Puck',
  Charon = 'Charon',
  Fenrir = 'Fenrir',
  Zephyr = 'Zephyr'
}

export interface TranslationSegment {
  startTime: string; // "MM:SS"
  endTime: string;   // "MM:SS"
  text: string;
}

export interface TranslationState {
  isLoading: boolean;
  // Result can be a simple string (summary) or structured segments (transcript)
  result: string | TranslationSegment[] | null;
  error: string | null;
  groundingUrls: Array<{ title: string; uri: string }> | null;
}

export interface VideoFile {
  file: File;
  previewUrl: string;
}