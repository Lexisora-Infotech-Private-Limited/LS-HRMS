import { useId, type ReactNode } from 'react';

/** A small illustration for a holiday, picked from its name (Christmas → tree, Diwali → diya, …). */
type Art = 'tree' | 'diya' | 'colours' | 'kite' | 'flag' | 'moon' | 'cross' | 'bow' | 'flute' | 'rakhi' | 'lotus' | 'star';

const RULES: [Art, RegExp][] = [
  ['tree', /christmas|xmas/],
  ['cross', /good friday|easter/],
  ['moon', /\beid\b|id-ul|idul|id ul|bakri|bakr-?id|muharram|milad|ramzan|ramadan/],
  ['flag', /republic|independence|gandhi|ambedkar|national|maharashtra|gujarat day|labour|may day|formation|statehood/],
  ['kite', /sankranti|uttarayan|lohri|pongal|bihu/],
  ['colours', /holi\b|dhuleti/],
  ['diya', /diwali|deepavali|dhanteras|bhai dooj|bhaubeej|new year|govardhan|kali puja|karthigai/],
  ['bow', /dussehra|dasara|vijaya|ram navami/],
  ['flute', /janmashtami|krishna/],
  ['rakhi', /raksha|rakhi/],
  ['lotus', /ganesh|vinayak|navratri|durga|onam|buddha|mahavir|guru|shivratri|ugadi|gudi|chhath|pooja|puja/],
];
const artOf = (name: string): Art => RULES.find(([, re]) => re.test(name.toLowerCase()))?.[0] ?? 'star';

export function FestivalArt({ name, size = 64 }: { name: string; size?: number }) {
  const mask = useId();
  const svg = (children: ReactNode) => (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true" fill="currentColor">
      {children}
    </svg>
  );
  switch (artOf(name)) {
    case 'tree':
      return svg(
        <>
          <path d="M24 2.5l1.8 3.7 4 .6-2.9 2.8.7 4-3.6-1.9-3.6 1.9.7-4-2.9-2.8 4-.6z" />
          <path d="M24 14l7 8h-3.4l6.4 8h-3.6l7.6 9H10l7.6-9H14l6.4-8H17z" opacity=".95" />
          <rect x="21.5" y="39" width="5" height="6" rx="1" />
          <circle cx="20" cy="27" r="1.4" opacity=".55" />
          <circle cx="28.5" cy="33" r="1.4" opacity=".55" />
          <circle cx="25" cy="21" r="1.2" opacity=".55" />
        </>,
      );
    case 'diya':
      return svg(
        <>
          <path d="M24 6c3.2 4 4.6 7.2 4.6 9.6a4.6 4.6 0 0 1-9.2 0C19.4 13.2 20.8 10 24 6z" />
          <path d="M24 12.5c1.2 1.6 1.8 2.8 1.8 3.7a1.8 1.8 0 0 1-3.6 0c0-.9.6-2.1 1.8-3.7z" opacity=".5" />
          <path d="M6 26h36c0 8-8 14-18 14S6 34 6 26z" />
          <path d="M18 40h12l-2 4h-8z" opacity=".8" />
        </>,
      );
    case 'colours':
      return svg(
        <>
          <circle cx="17" cy="18" r="9" />
          <circle cx="31" cy="20" r="7" opacity=".75" />
          <circle cx="23" cy="32" r="8" opacity=".6" />
          <circle cx="36" cy="33" r="3.5" opacity=".85" />
          <circle cx="9" cy="33" r="3" opacity=".7" />
          <circle cx="38" cy="10" r="2.5" opacity=".7" />
        </>,
      );
    case 'kite':
      return svg(
        <>
          <path d="M24 3l13 15-13 15-13-15z" />
          <path d="M24 3v30M11 18h26" stroke="currentColor" strokeWidth="1" opacity=".35" fill="none" />
          <path d="M24 33c-2 4 2 6 0 9s2 4 1 5" stroke="currentColor" strokeWidth="1.6" fill="none" strokeLinecap="round" />
          <path d="M21 38l-3-1.5 1 3zM26 43l3-1 -1.5 3z" opacity=".8" />
        </>,
      );
    case 'flag':
      return (
        <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true">
          <rect x="8" y="5" width="2.6" height="39" rx="1.3" fill="currentColor" />
          <rect x="11.5" y="8" width="29" height="7.5" rx="1" fill="#ff9933" />
          <rect x="11.5" y="15.5" width="29" height="7.5" fill="#ffffff" />
          <rect x="11.5" y="23" width="29" height="7.5" rx="1" fill="#138808" />
          <circle cx="26" cy="19.25" r="2.6" fill="none" stroke="#1e3a8a" strokeWidth="1" />
          <circle cx="26" cy="19.25" r=".6" fill="#1e3a8a" />
        </svg>
      );
    case 'moon':
      return svg(
        <>
          <mask id={mask}>
            <rect width="48" height="48" fill="#fff" />
            <circle cx="28" cy="20" r="13" fill="#000" />
          </mask>
          <circle cx="21" cy="25" r="16" mask={`url(#${mask})`} />
          <path d="M36 12l1.5 3.2 3.5.4-2.6 2.4.7 3.5-3.1-1.8-3.1 1.8.7-3.5-2.6-2.4 3.5-.4z" />
        </>,
      );
    case 'cross':
      return svg(<path d="M21 4h6v10h10v6H27v24h-6V20H11v-6h10z" />);
    case 'bow':
      return svg(
        <>
          <path d="M12 6c14 6 14 30 0 36" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
          <path d="M12 6v36" stroke="currentColor" strokeWidth="1.2" opacity=".6" />
          <path d="M8 24h30" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
          <path d="M44 24l-7-4.5v9z" />
        </>,
      );
    case 'flute':
      return svg(
        <>
          <rect x="4" y="27" width="40" height="5" rx="2.5" transform="rotate(-25 24 29.5)" />
          <path d="M30 4c6 2 9 8 6 14-3-1-7-6-6-14z" opacity=".85" />
          <circle cx="33.5" cy="12" r="2" opacity=".45" />
        </>,
      );
    case 'rakhi':
      return svg(
        <>
          <path d="M2 24h44" stroke="currentColor" strokeWidth="2" strokeLinecap="round" opacity=".7" />
          {Array.from({ length: 8 }, (_, i) => (
            <ellipse key={i} cx="24" cy="15" rx="3.6" ry="7" transform={`rotate(${i * 45} 24 24)`} opacity=".85" />
          ))}
          <circle cx="24" cy="24" r="5" opacity=".6" />
        </>,
      );
    case 'lotus':
      return svg(
        <>
          <path d="M24 8c4 5 5 11 0 22-5-11-4-17 0-22z" />
          <path d="M8 18c7 0 12 5 16 12-8 1-14-3-16-12zM40 18c-7 0-12 5-16 12 8 1 14-3 16-12z" opacity=".8" />
          <path d="M6 31c6 4 12 5 18 5s12-1 18-5c-4 7-10 10-18 10S10 38 6 31z" opacity=".65" />
        </>,
      );
    default:
      return svg(<path d="M24 4l4.3 12.7L41 21l-12.7 4.3L24 38l-4.3-12.7L7 21l12.7-4.3zM38 32l1.6 4.4L44 38l-4.4 1.6L38 44l-1.6-4.4L32 38l4.4-1.6z" />);
  }
}
