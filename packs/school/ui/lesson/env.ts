// What the shared lesson pieces need from the app they run in, given by a context so the pieces themselves import
// nothing from Electron: the desktop passes its picture search (api.figures.find) and LaTeX-to-text. Without a provider, no pictures are looked up and math shows as written.
import { createContext, useContext } from 'react';

export interface FoundPicture {
  image: string;
  title: string;
  credit: string;
  page: string;
}

export interface LessonEnv {
  /** An openly licensed picture for these search words, or null. */
  findFigure?: (search: string) => Promise<FoundPicture | null>;
  /** LaTeX as readable text, shown until the math is drawn (or if it can't be). */
  texText?: (tex: string) => string;
}

export const LessonEnvContext = createContext<LessonEnv>({});
export const useLessonEnv = () => useContext(LessonEnvContext);

/** Reduced motion asked for (Windows, Android, or Kea's own Settings → Appearance switch). */
export const reducedMotion = () => (typeof document !== 'undefined' && document.documentElement.classList.contains('reduce-motion')) || (typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
