import React from 'react';
import { Sparkles, Video, Languages } from 'lucide-react';

export const Header: React.FC = () => {
  return (
    <header className="border-b border-slate-800 bg-slate-900/50 backdrop-blur-xl sticky top-0 z-50">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <div className="bg-indigo-500/10 p-2 rounded-lg">
            <Video className="w-6 h-6 text-indigo-400" />
          </div>
          <div>
            <h1 className="text-xl font-bold bg-gradient-to-r from-white to-slate-400 bg-clip-text text-transparent">
              Gemini Video Translator
            </h1>
            <p className="text-xs text-slate-500 hidden sm:block">Powered by Google Gemini 2.5 Flash</p>
          </div>
        </div>
        
        <div className="flex items-center gap-4 text-sm text-slate-400">
          <div className="hidden md:flex items-center gap-1">
            <Sparkles className="w-4 h-4 text-yellow-500" />
            <span>AI Powered</span>
          </div>
          <div className="hidden md:flex items-center gap-1">
            <Languages className="w-4 h-4 text-green-500" />
            <span>Multi-language</span>
          </div>
        </div>
      </div>
    </header>
  );
};