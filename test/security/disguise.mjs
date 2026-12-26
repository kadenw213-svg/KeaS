// What "passing as another browser" or "hiding automation" looks like in code, for the tests that keep it out
// (test/security/noDisguise.test.mjs for the core, and one in each pack that shows web pages): Kea's own rule,
// docs/contracts/realbrowser.md.
import fs from 'node:fs';
import path from 'node:path';

/** Every source file under these folders that ships in the app (not tests). */
export function sources(dirs) {
  const out = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === 'test' || e.name === 'fixtures') continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(cjs|mjs|js|ts|tsx)$/.test(e.name)) out.push(p);
    }
  };
  for (const d of dirs) if (fs.existsSync(d)) walk(d);
  return out;
}
/** A file's code without its comments (a comment may name what Kea doesn't do). */
export const code = (file) =>
  fs
    .readFileSync(file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .filter((l) => !/^\s*(\/\/|\*)/.test(l))
    .join('\n');

const FORBIDDEN = [
  [/\.setUserAgent\s*\(/, 'changes a browser session’s user agent'],
  [/userAgentFallback\s*=[^=]/, 'changes the app’s user agent'],
  [/setUserAgentOverride|userAgentMetadata/, 'overrides the user agent through the debugger'],
  [/appendSwitch\(\s*['"`]user-agent/, 'starts the browser with another user agent'],
  [/AutomationControlled/, 'hides automation from pages'],
  [/navigator\s*,\s*['"`]webdriver['"`]|navigator\.webdriver\s*=/, 'changes navigator.webdriver'],
  [/excludeSwitches|--enable-automation/, 'plays with the automation switch']
];
/** Every disguise found in these folders: ["file: what it does"], with paths from `root`. */
export function disguises(root, dirs) {
  const found = [];
  for (const f of sources(dirs.map((d) => path.join(root, d)))) {
    const text = code(f);
    for (const [re, what] of FORBIDDEN) if (re.test(text)) found.push(`${path.relative(root, f).replace(/\\/g, '/')}: ${what}`);
  }
  return found;
}
