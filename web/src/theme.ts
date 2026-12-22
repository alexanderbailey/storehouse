export type Theme = 'system' | 'light' | 'dark';
const dark = matchMedia('(prefers-color-scheme: dark)');
export const getTheme = () => (localStorage.getItem('theme') as Theme | null) ?? 'system';
function paint() {
  const t = getTheme();
  const on = t === 'dark' || (t === 'system' && dark.matches);
  document.documentElement.dataset.theme = on ? 'dark' : 'light';
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', on ? '#101211' : '#eceeec');
}
export function setTheme(t: Theme) {
  localStorage.setItem('theme', t);
  paint();
}
dark.addEventListener('change', paint);
paint();
