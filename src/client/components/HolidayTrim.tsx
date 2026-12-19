import { useEffect, useState } from 'react';
import { isHolidaySeason } from '../holidaySeason';
import './HolidayTrim.css';

const bulbs = [
  [18, 5, -15, '#f05a51'], [53, 10, -7, '#ffc448'], [88, 11, 4, '#39c6bd'],
  [123, 8, 12, '#ff8751'], [181, 6, -13, '#62bcea'], [216, 10, -3, '#f05a51'],
  [251, 11, 6, '#ffd253'], [286, 7, 16, '#38bd98'],
] as const;

export default function HolidayTrim() {
  const [active, setActive] = useState(() => isHolidaySeason(new Date()));
  useEffect(() => {
    const check = () => setActive(isHolidaySeason(new Date()));
    const timer = window.setInterval(check, 60000);
    document.addEventListener('visibilitychange', check);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', check);
    };
  }, []);
  if (!active) return null;
  return <svg className="holiday-trim" width="100%" height="26" aria-hidden="true" focusable="false">
    <defs>
      <g id="fir-tip" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" fill="none">
        <path d="M0 0H27M3 0l8-5M7 0l9-5M12 0l9-4M17 0l7-3M3 0l8 5M7 0l9 5M12 0l9 4M17 0l7 3" />
      </g>
      <radialGradient id="bulb-glow"><stop stopColor="#fff9c0"/><stop offset=".45" stopColor="#ffd778" stopOpacity=".5"/><stop offset="1" stopColor="#ffc567" stopOpacity="0"/></radialGradient>
      <pattern id="holiday-lights" width="312" height="26" patternUnits="userSpaceOnUse">
        <path d="M0 2Q78 21 156 2Q234 21 312 2" fill="none" stroke="#355d4c" strokeWidth="1.5"/>
        <g transform="translate(156 2)">
          {[0, 180, 25, 155, -9, 189].map((angle, i) =>
            <use key={angle} href="#fir-tip" transform={`rotate(${angle}) scale(${i < 2 ? 1.35 : .85})`} color={['#174b39','#174b39','#31715a','#31715a','#589371','#589371'][i]} />)}
          <circle cx="-4" cy="3" r="3.4" fill="#bd3435"/><circle cx="3" cy="3" r="3.6" fill="#ec5947"/>
          <circle cy="8" r="3.5" fill="#d43838"/><circle cx="-1" cy="7" r="1" fill="#ffb79c"/>
        </g>
        {bulbs.map(([x,y,angle,color], i) => <g key={x} transform={`translate(${x} ${y}) rotate(${angle})`}>
          <rect x="-2.6" y="0" width="5.2" height="5" rx="1" fill="#244c41"/>
          <ellipse cy="8.5" rx="3.9" ry="5.4" fill={color}/>
          <circle className="holiday-glow" cy="8" r="11" fill="url(#bulb-glow)" style={{ animationDelay: '-' + (i * 1.7) + 's' }}/>
          <ellipse cx="-1.3" cy="7.3" rx=".9" ry="2" fill="white" opacity=".85"/>
        </g>)}
      </pattern>
    </defs>
    <rect width="100%" height="100%" fill="url(#holiday-lights)"/>
  </svg>;
}
