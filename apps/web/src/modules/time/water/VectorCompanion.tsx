import type { Pose } from './sequence';

/**
 * The drawn companion: a young professional in a denim jacket over a white tee, black jeans and
 * white sneakers, carrying a water bottle. It is the stand-in until a 3D model is configured, and
 * the fallback when WebGL is unavailable — so it plays the same visit as the model would:
 *
 *   walking   legs stride, free arm counter-swings, bottle hangs at the side
 *   waving    stands, free arm waves overhead, bottle held out
 *   drinking  elbow up, bottle tipped to the mouth, head back a touch
 *   cheering  thumbs-up overhead, open smile, a small hop
 *
 * Every pose is a class on the root; the stylesheet moves the parts. The bottle arm has an elbow —
 * a single rigid arm cannot bring a bottle to the mouth — and both its joints pivot from fixed
 * points in the drawing (see water.css), because the arm's own box moves as the water sloshes.
 */
export function VectorCompanion({ pose }: { pose: Pose }) {
  return (
    <svg className={`wc-mate wc-vec pose-${pose}`} viewBox="0 0 92 122" aria-hidden="true">
      <defs>
        <clipPath id="wc-bottle-clip">
          <path d={BOTTLE} />
        </clipPath>
      </defs>

      <ellipse className="wc-shadow" cx="46" cy="116" rx="21" ry="4" fill="#0f172a" opacity=".18" />

      <g className="wc-body">
        {/* Legs, far one first — black jeans, white sneakers, toes the way they walk */}
        <g className="wc-leg b">
          <rect x="37" y="70" width="10" height="35" rx="5" fill="#111827" />
          <path d="M37 103h12a4 4 0 0 1 4 4v4H37z" fill="#e2e8f0" />
          <rect x="37" y="109" width="16" height="3" rx="1.5" fill="#cbd5e1" />
        </g>
        <g className="wc-leg f">
          <rect x="45" y="70" width="10" height="35" rx="5" fill="#1f2937" />
          <path d="M45 103h12a4 4 0 0 1 4 4v4H45z" fill="#f8fafc" />
          <rect x="45" y="109" width="16" height="3" rx="1.5" fill="#e2e8f0" />
        </g>

        {/* Far arm, behind the body: swings, waves, gives the thumbs-up */}
        <g className="wc-arm-free">
          <path d="M31 44h9v24a4.5 4.5 0 0 1-9 0z" fill="#3b6aa3" />
          <path className="wc-thumb" d="M33.9 70h3.2v5.2a1.6 1.6 0 0 1-3.2 0z" fill="#dfa37a" />
          <circle cx="35.5" cy="70" r="4.2" fill="#dfa37a" />
        </g>

        {/* Neck, denim jacket, white tee */}
        <rect x="41" y="31" width="10" height="11" rx="4.5" fill="#d79a6e" />
        <path d="M46 40c-9 0-14 4-14 11v19c0 5 2 8 6 9h16c4-1 6-4 6-9V51c0-7-5-11-14-11z" fill="#4e7cb3" />
        <rect x="42" y="40" width="9" height="38" rx="2" fill="#f1f5f9" />
        <path d="M42 41v37M51 41v37" stroke="#3b6aa3" strokeWidth="1.6" strokeLinecap="round" />
        <rect x="52.6" y="52" width="5.6" height="5" rx="1.2" fill="#3b6aa3" opacity=".75" />
        <path d="M33 70h26" stroke="#3b6aa3" strokeWidth="2" strokeLinecap="round" opacity=".55" />

        {/* Head, three-quarters towards the way they face */}
        <g className="wc-head">
          <circle cx="35" cy="25" r="2.8" fill="#dfa37a" />
          <circle cx="46" cy="23" r="13.5" fill="#eab08a" />
          <path
            d="M32.2 25.5C30.6 12.5 37.4 4.6 46.5 4.6c9 0 14.6 6.4 13.4 16.6-1.8-4.4-4.8-6.8-8.8-7.4-4.8-.8-9 1.4-12.6 2.6-2.6.9-4.4 2.8-5.4 5.8z"
            fill="#2b2f3a"
          />
          <path d="M44.2 19h4.8M52.6 19h4.8" stroke="#2b2f3a" strokeWidth="1.8" strokeLinecap="round" />
          <ellipse className="wc-eye" cx="46.6" cy="24" rx="1.9" ry="2.4" fill="#1f2937" />
          <ellipse className="wc-eye" cx="54.8" cy="24" rx="1.9" ry="2.4" fill="#1f2937" />
          <path d="M57 26.6q1.8 2.1-.3 2.9" stroke="#c9865c" strokeWidth="1.5" fill="none" strokeLinecap="round" />
          <path className="wc-smile" d="M47.6 32.4q3.6 3.2 7.2 0" stroke="#a65f3a" strokeWidth="1.8" fill="none" strokeLinecap="round" />
          <path className="wc-grin" d="M47.4 31.4q3.8 5.6 7.6 0z" fill="#7c2d12" />
        </g>

        {/* Near arm, jointed: upper arm from the shoulder, forearm + hand + bottle from the elbow */}
        <g className="wc-uarm">
          <path d="M52 44h9v13H52z" fill="#5b8ac5" />
          <circle cx="56.5" cy="57" r="4.5" fill="#5b8ac5" />
          <g className="wc-farm">
            <path d="M52 57h9v7a4.5 4.5 0 0 1-9 0z" fill="#5b8ac5" />
            <rect x="56" y="50" width="6" height="6" rx="1.8" fill="#38bdf8" />
            <rect x="57" y="55" width="4" height="3" fill="#bae6fd" />
            <path d={BOTTLE} fill="#e0f2fe" stroke="#7dd3fc" strokeWidth="1.5" strokeLinejoin="round" />
            <g clipPath="url(#wc-bottle-clip)">
              <path className="wc-wave" d="M41 70q4-3 8 0t8 0t8 0t8 0v22H41z" fill="#38bdf8" opacity=".85" />
            </g>
            <path d="M56 65v14" stroke="#fff" strokeWidth="2" strokeLinecap="round" opacity=".55" />
            <circle cx="56.5" cy="66" r="4.4" fill="#eab08a" />
          </g>
        </g>
      </g>
    </svg>
  );
}

const BOTTLE = 'M53 62a6 6 0 0 1 3.5-5.5h5A6 6 0 0 1 65 62v20a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4z';
