import { Zap } from 'lucide-react';

declare const __APP_VERSION__: string;

export function Brand() {
  return <div className="brand">
    <span className="brand-mark"><Zap size={20} strokeWidth={2.3} fill="currentColor" /></span>
    <span>GlowShare<span className="brand-version">v{__APP_VERSION__}</span></span>
  </div>;
}
