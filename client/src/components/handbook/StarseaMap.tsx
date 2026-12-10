import { useId } from 'react';
import type { Islet, StarMap } from '@/utils/handbookStarsea';

interface Props {
  map: StarMap;
  name: string;
  stationLabel: string;
  islets: readonly Islet[];
  selected: string | null;
  visited: ReadonlySet<string>;
  highlighted: ReadonlySet<string>;
  getName: (islet: Islet) => string;
  getRegion: (id: string) => string;
  onSelect: (id: string) => void;
  onGate: (id: string) => void;
}

const STARS = Array.from({ length: 92 }, (_, index) => ({
  x: ((index * 173 + 13) % 487) / 487,
  y: ((index * 107 + 43) % 503) / 503,
  radius: index % 11 === 0 ? 1.4 : 0.65,
}));

const activities: Record<string, string> = {
  ore: 'M-7 4L-2-6H5L8 1 3 7Z', shore: 'M-8 5Q0-12 8 5Q0 10-8 5Z',
  riverFish: 'M-8 0Q0-9 6 0Q0 9-8 0ZM6 0L10-4V4Z',
  seaFish: 'M-8 0Q0-9 6 0Q0 9-8 0ZM6 0L10-4V4Z',
  fish: 'M-8 0Q0-9 6 0Q0 9-8 0ZM6 0L10-4V4Z',
  insect: 'M0-7V7M0 0Q-12-10-9 0Q-6 10 0 1Q6 10 9 0Q12-10 0 0Z',
  crop: 'M0 8V-3Q-8-8-9-2Q-5 3 0 4Q9 1 8-6Q3-7 0-3',
  specialty: 'M0-8L5 0 0 8-5 0Z', play: 'M0-8L2-2 8-2 3 2 5 8 0 4-5 8-3 2-8-2-2-2Z',
};

export function StarseaMap({ map, name, stationLabel, islets, selected, visited, highlighted, getName, getRegion, onSelect, onGate }: Props) {
  const gradient = useId();
  const [left, top, width, height] = map.crop;
  const [stationX, stationY] = map.station;
  return (
    <svg viewBox={map.crop.join(' ')} role="group" aria-label={name}
      className="mx-auto block max-h-[55vh] w-full rounded-xl border border-border bg-[#0b142b]">
      <defs>
        <radialGradient id={gradient}>
          <stop stopColor="#4d79bc" stopOpacity=".36" />
          <stop offset="1" stopColor="#243c75" stopOpacity=".05" />
        </radialGradient>
      </defs>
      <ellipse cx={left + width / 2} cy={top + height / 2} rx={width * .39} ry={height * .39}
        fill={`url(#${gradient})`} stroke="#8ea9d2" strokeOpacity=".45" strokeDasharray="2 6" />
      {STARS.map(({ x, y, radius }, index) => (
        <circle key={index} cx={left + x * width} cy={top + y * height} r={radius} fill="#dde9ff" opacity={index % 4 === 0 ? '.9' : '.45'} />
      ))}
      <circle cx={stationX} cy={stationY} r={18} fill="#273a64" stroke="#829bd3" />
      <path transform={`translate(${stationX} ${stationY})`} fill="#f9e5a8"
        d="M4 -8A9 9 0 1 0 7 6C0 9-6 1-2-6Z" />
      <text x={stationX} y={stationY + 32} textAnchor="middle" fill="#e7edff" fontSize={11}>{stationLabel}</text>
      {islets.map((islet) => {
        const point = map.points[islet.id];
        if (!point) return null;
        const active = selected === islet.id;
        const lit = highlighted.has(islet.id);
        return (
          <g key={islet.id} transform={`translate(${point.join(' ')})`} role="button" tabIndex={0}
            aria-label={getName(islet)} aria-pressed={active} className="cursor-pointer outline-none focus-visible:[&>circle:first-of-type]:stroke-white"
            onClick={() => onSelect(islet.id)} onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                onSelect(islet.id);
              }
            }}>
            <circle r={18} fill={active ? '#584621' : '#20365b'} stroke={active ? '#ffe0a1' : '#98b7e5'} strokeWidth={active ? 2.5 : 1} />
            {lit && <circle r={23} fill="none" stroke="#8af5cd" strokeWidth={2} className="motion-safe:animate-pulse" />}
            <path d={activities[islet.type] ?? activities.specialty} fill="none" stroke="#eff5ff" strokeWidth={1.5} />
            {visited.has(islet.id) && <text x={13} y={-11} fill="#ffe0a1" fontSize={12}>✓</text>}
            <text y={33} textAnchor="middle" fill="white" stroke="#0b142b" strokeWidth="3" paintOrder="stroke" fontSize={11}>{getName(islet)}</text>
          </g>
        );
      })}
      {map.gates.map((gate) => {
        const x = Math.max(left + 54, Math.min(left + width - 54, gate.at[0]));
        return (
          <g key={gate.to} transform={`translate(${x} ${gate.at[1]})`} role="button" tabIndex={0}
            aria-label={getRegion(gate.to)} className="cursor-pointer outline-none focus-visible:[&>rect]:stroke-white"
            onClick={() => onGate(gate.to)} onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                onGate(gate.to);
              }
            }}>
            <circle cx={gate.at[0] - x} r={5} fill="#a7c9ff" />
            <rect x={-51} y={-12} width={102} height={24} rx={8} fill="#263c65" stroke="#8ca9da" />
            <text y={4} textAnchor="middle" fill="#f1f5ff" fontSize={10}>{getRegion(gate.to)} ↗</text>
          </g>
        );
      })}
    </svg>
  );
}
