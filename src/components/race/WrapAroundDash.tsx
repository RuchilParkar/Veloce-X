import React, { useEffect, useRef } from 'react';
import { DashStyle, SpeedUnit, TyreCompound } from '../../types/game';

export interface LiveDashData {
  speedKmh: number;
  rpmRatio: number; // 0..1
  maxRpm: number;
  gear: string; // 'N' | 'R' | '1'..'8'
  throttle: number; // 0..1
  brake: number; // 0..1
  ersRatio: number; // 0..1
  ersDeploying: boolean;
  ersRecharging: boolean;
  drsAvailable: boolean;
  drsActive: boolean;
  boostReady: boolean;
  overtakeActive: boolean;
  driverName: string;
  position: number;
  totalRacers: number;
  tyreCompound: TyreCompound;
  tyrePct: number;
  fuelPct: number;
  sector: 1 | 2 | 3;
  isRealRace: boolean;
}

interface WrapAroundDashProps {
  dashDataRef: React.MutableRefObject<LiveDashData>;
  dashStyle: DashStyle;
  speedUnit: SpeedUnit;
  isMobile: boolean;
  wheelTempsC?: [number, number, number, number];
  wheelWearPct?: [number, number, number, number];
}

const PEDAL_SEGS = 10;
const SHIFT_LEDS = 12;

const START_DEG = 135;
const SWEEP_DEG = 270;
const END_DEG = START_DEG + SWEEP_DEG;

function polarToCartesian(cx: number, cy: number, r: number, angleDeg: number) {
  const rad = (angleDeg * Math.PI) / 180;
  return {
    x: cx + r * Math.cos(rad),
    y: cy + r * Math.sin(rad),
  };
}

function describeArc(cx: number, cy: number, r: number, startDeg: number, endDeg: number): string {
  const start = polarToCartesian(cx, cy, r, startDeg);
  const end = polarToCartesian(cx, cy, r, endDeg);
  const largeArc = endDeg - startDeg <= 180 ? 0 : 1;
  return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${r} ${r} 0 ${largeArc} 1 ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
}

const OUTER_R = 94;
const OUTER_ARC_PATH = describeArc(120, 120, OUTER_R, START_DEG, END_DEG);
const OUTER_ARC_LEN = (SWEEP_DEG / 360) * 2 * Math.PI * OUTER_R;

const KMH_TICKS = [0, 60, 120, 180, 240, 300, 360];
const MPH_TICKS = [0, 40, 80, 120, 160, 200, 240];

export const WrapAroundDash: React.FC<WrapAroundDashProps> = ({
  dashDataRef,
  dashStyle,
  speedUnit,
  isMobile,
  wheelTempsC,
  wheelWearPct,
}) => {
  const effectiveStyle: DashStyle = isMobile ? 'Compact' : dashStyle;

  const primarySpeedRef = useRef<HTMLDivElement | null>(null);
  const primaryUnitRef = useRef<HTMLDivElement | null>(null);
  const speedArcRef = useRef<SVGPathElement | null>(null);
  const rpmNumRef = useRef<HTMLDivElement | null>(null);
  const gearNumRef = useRef<HTMLDivElement | null>(null);
  const compactGearRef = useRef<HTMLDivElement | null>(null);
  const drsPillRef = useRef<HTMLDivElement | null>(null);

  const brakeFillRef = useRef<HTMLDivElement | null>(null);
  const throttleFillRef = useRef<HTMLDivElement | null>(null);
  const brakePctRef = useRef<HTMLDivElement | null>(null);
  const throttlePctRef = useRef<HTMLDivElement | null>(null);

  const shiftLedRefs = useRef<Array<HTMLDivElement | null>>([]);
  const brakeSegRefs = useRef<Array<HTMLDivElement | null>>([]);
  const throttleSegRefs = useRef<Array<HTMLDivElement | null>>([]);

  useEffect(() => {
    let rafId = 0;
    let lastDraw = 0;

    const tick = (now: number) => {
      rafId = requestAnimationFrame(tick);
      if (now - lastDraw < 20) return; // ~50 Hz direct DOM update
      lastDraw = now;

      const d = dashDataRef.current;
      const kmh = Math.max(0, Math.round(d.speedKmh));
      const mph = Math.max(0, Math.round(d.speedKmh * 0.621371));
      const maxScale = speedUnit === 'mph' ? 240 : 360;
      const mainVal = speedUnit === 'mph' ? mph : kmh;

      if (primarySpeedRef.current) primarySpeedRef.current.textContent = String(mainVal);
      if (primaryUnitRef.current) {
        primaryUnitRef.current.textContent = speedUnit === 'mph' ? 'MPH' : 'KM/H';
      }

      if (speedArcRef.current) {
        const speedFrac = Math.max(0, Math.min(1, mainVal / maxScale));
        speedArcRef.current.style.strokeDashoffset = String(OUTER_ARC_LEN * (1 - speedFrac));
      }

      const rpm = Math.max(0, Math.min(1, d.rpmRatio));
      const rpmVal = Math.round(rpm * d.maxRpm);
      if (rpmNumRef.current) {
        rpmNumRef.current.textContent = `RPM: ${rpmVal.toLocaleString()}`;
      }

      // Curved shift-light LEDs across top of speedometer
      const flashOn = rpm > 0.94 && Math.sin(now * 0.045) > 0;
      for (let i = 0; i < SHIFT_LEDS; i++) {
        const led = shiftLedRefs.current[i];
        if (!led) continue;
        const threshold = 0.48 + (i / SHIFT_LEDS) * 0.46;
        const lit = flashOn || rpm >= threshold;
        if (!lit) {
          led.style.backgroundColor = 'rgba(255,255,255,0.14)';
          led.style.boxShadow = 'none';
        } else if (i >= 9 || flashOn) {
          const col = i >= 10 ? '#3b82f6' : '#ef4444';
          led.style.backgroundColor = col;
          led.style.boxShadow = `0 0 8px ${col}`;
        } else if (i >= 5) {
          led.style.backgroundColor = '#facc15';
          led.style.boxShadow = '0 0 6px #facc15';
        } else {
          led.style.backgroundColor = '#22c55e';
          led.style.boxShadow = '0 0 6px #22c55e';
        }
      }

      if (gearNumRef.current) {
        gearNumRef.current.textContent = d.gear;
      }
      if (compactGearRef.current) {
        compactGearRef.current.textContent = d.gear;
      }

      // Brake & Throttle bars
      const brkPct = Math.round(Math.max(0, Math.min(1, d.brake)) * 100);
      const thrPct = Math.round(Math.max(0, Math.min(1, d.throttle)) * 100);
      if (brakeFillRef.current) brakeFillRef.current.style.height = `${brkPct}%`;
      if (throttleFillRef.current) throttleFillRef.current.style.height = `${thrPct}%`;
      if (brakePctRef.current) brakePctRef.current.textContent = `${brkPct}%`;
      if (throttlePctRef.current) throttlePctRef.current.textContent = `${thrPct}%`;

      const brakeLit = Math.round((brkPct / 100) * PEDAL_SEGS);
      for (let i = 0; i < PEDAL_SEGS; i++) {
        const seg = brakeSegRefs.current[i];
        if (!seg) continue;
        seg.style.backgroundColor = i < brakeLit ? '#ef4444' : 'rgba(255,255,255,0.08)';
      }

      const thrLit = Math.round((thrPct / 100) * PEDAL_SEGS);
      for (let i = 0; i < PEDAL_SEGS; i++) {
        const seg = throttleSegRefs.current[i];
        if (!seg) continue;
        seg.style.backgroundColor = i < thrLit ? '#22c55e' : 'rgba(255,255,255,0.08)';
      }

      if (drsPillRef.current) {
        if (d.drsActive) {
          drsPillRef.current.textContent = 'DRS · OPEN';
          drsPillRef.current.style.borderColor = 'rgba(34,197,94,0.8)';
          drsPillRef.current.style.color = '#4ade80';
          drsPillRef.current.style.backgroundColor = 'rgba(34,197,94,0.15)';
        } else if (d.drsAvailable) {
          drsPillRef.current.textContent = 'DRS · READY';
          drsPillRef.current.style.borderColor = 'rgba(56,189,248,0.65)';
          drsPillRef.current.style.color = '#e0f2fe';
          drsPillRef.current.style.backgroundColor = 'rgba(56,189,248,0.16)';
        } else {
          drsPillRef.current.textContent = 'DRS · OFF';
          drsPillRef.current.style.borderColor = 'rgba(255,255,255,0.10)';
          drsPillRef.current.style.color = '#94a3b8';
          drsPillRef.current.style.backgroundColor = 'rgba(255,255,255,0.03)';
        }
      }
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [dashDataRef, speedUnit]);

  const ticks = speedUnit === 'mph' ? MPH_TICKS : KMH_TICKS;

  const renderCircularSpeedo = (sizeClass: string) => (
    <div
      className={`relative ${sizeClass} rounded-full bg-[#0c121a]/95 border-2 border-white/20 shadow-[0_0_28px_rgba(24,119,242,0.28)] flex items-center justify-center shrink-0 select-none`}
    >
      {/* Curved Shift-Light LEDs arching over the top */}
      <div className="pointer-events-none absolute -top-2.5 left-1/2 -translate-x-1/2 flex items-center justify-center gap-1 z-20">
        {Array.from({ length: SHIFT_LEDS }).map((_, i) => {
          const offset = (i - (SHIFT_LEDS - 1) / 2) / ((SHIFT_LEDS - 1) / 2); // -1..1
          const archY = offset * offset * 8;
          return (
            <div
              key={i}
              ref={(el) => {
                shiftLedRefs.current[i] = el;
              }}
              style={{ transform: `translateY(${archY.toFixed(1)}px)` }}
              className="w-2 h-2 rounded-full bg-white/15 border border-black/40"
            />
          );
        })}
      </div>

      <svg viewBox="0 0 240 240" className="absolute inset-0 w-full h-full">
        <defs>
          <linearGradient id="speedo-arc-grad" x1="0%" y1="100%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="#0ea5e9" />
            <stop offset="60%" stopColor="#38bdf8" />
            <stop offset="100%" stopColor="#3b82f6" />
          </linearGradient>
        </defs>

        {/* Outer Speed Track */}
        <path
          d={OUTER_ARC_PATH}
          fill="none"
          stroke="#13233a"
          strokeWidth="18"
          strokeLinecap="butt"
        />
        {/* Outer Speed Active Fill */}
        <path
          ref={speedArcRef}
          d={OUTER_ARC_PATH}
          fill="none"
          stroke="url(#speedo-arc-grad)"
          strokeWidth="18"
          strokeLinecap="butt"
          strokeDasharray={OUTER_ARC_LEN}
          strokeDashoffset={OUTER_ARC_LEN}
        />

        {/* Scale Ticks */}
        {ticks.map((val, idx) => {
          const angle = START_DEG + (idx / (ticks.length - 1)) * SWEEP_DEG;
          const pos = polarToCartesian(120, 120, OUTER_R - 20, angle);
          return (
            <text
              key={val}
              x={pos.x}
              y={pos.y}
              textAnchor="middle"
              dominantBaseline="central"
              fill="#cbd5e1"
              fontSize="10"
              fontWeight="700"
              className="tabular-nums"
            >
              {val}
            </text>
          );
        })}
      </svg>

      {/* Center Readout Stack */}
      <div className="relative z-10 flex flex-col items-center justify-center text-center mt-2">
        <div
          ref={primarySpeedRef}
          className="text-[36px] sm:text-[40px] font-bold text-white tabular-nums leading-none tracking-tight"
        >
          0
        </div>
        <div
          ref={primaryUnitRef}
          className="text-[9px] font-semibold tracking-wider text-[#94a3b8] mt-0.5"
        >
          {speedUnit === 'mph' ? 'MPH' : 'KM/H'}
        </div>

        {/* Boxed Gear Badge */}
        <div
          ref={gearNumRef}
          className="mt-1.5 min-w-[30px] px-2 py-0.5 rounded bg-white/10 border border-white/25 text-[18px] font-extrabold text-white tabular-nums leading-tight"
        >
          N
        </div>

        <div
          ref={rpmNumRef}
          className="mt-1 text-[10px] font-mono-tech font-semibold text-[#cbd5e1] tabular-nums leading-none"
        >
          RPM: 0
        </div>
      </div>
    </div>
  );

  const posClass = isMobile
    ? 'pointer-events-none fixed bottom-3 left-1/2 -translate-x-1/2 z-20'
    : 'pointer-events-none relative z-20';

  if (effectiveStyle === 'Minimal') {
    return (
      <div
        data-testid="dash-minimal"
        className={`${posClass} flex items-center gap-4 px-5 py-2 rounded-full bg-[#0e1116]/95 border border-white/10 shadow-[0_10px_28px_rgba(0,0,0,0.5)]`}
      >
        <div ref={compactGearRef} className="text-2xl font-extrabold text-[#38bdf8] leading-none">
          N
        </div>
        <div className="flex items-baseline gap-1.5">
          <div
            ref={primarySpeedRef}
            className="text-2xl font-bold text-[#f4f5f7] tabular-nums leading-none"
          >
            0
          </div>
          <div ref={primaryUnitRef} className="text-[10px] font-semibold text-[#94a3b8]">
            {speedUnit === 'mph' ? 'MPH' : 'KM/H'}
          </div>
        </div>
        <div
          ref={drsPillRef}
          className="px-2.5 py-0.5 rounded-full border text-[10px] font-semibold"
        >
          DRS · OFF
        </div>
      </div>
    );
  }

  if (effectiveStyle === 'Compact') {
    return (
      <div
        data-testid={isMobile ? 'mobile-hud-speedo' : 'dash-compact'}
        className={`${posClass} flex items-end gap-2.5`}
      >
        <div className="flex flex-col-reverse gap-[2px] h-14 w-2 px-1 py-1.5 rounded-full bg-[#0e1116]/85 border border-white/10">
          {Array.from({ length: PEDAL_SEGS }).map((_, i) => (
            <div
              key={i}
              ref={(el) => {
                brakeSegRefs.current[i] = el;
              }}
              className="flex-1 rounded-full bg-white/10"
            />
          ))}
        </div>

        {renderCircularSpeedo(isMobile ? 'w-36 h-36' : 'w-44 h-44')}

        <div className="flex flex-col-reverse gap-[2px] h-14 w-2 px-1 py-1.5 rounded-full bg-[#0e1116]/85 border border-white/10">
          {Array.from({ length: PEDAL_SEGS }).map((_, i) => (
            <div
              key={i}
              ref={(el) => {
                throttleSegRefs.current[i] = el;
              }}
              className="flex-1 rounded-full bg-white/10"
            />
          ))}
        </div>
      </div>
    );
  }

  const temps = wheelTempsC ?? [90, 90, 88, 88];
  const wears = wheelWearPct ?? [100, 100, 100, 100];

  // Centerpiece: Left Brake/Throttle card + Circular Speedometer + Right 4-Wheel Tyre card
  return (
    <div
      data-testid="dash-wrap-around"
      className={`${posClass} flex items-center justify-center shrink-0`}
    >
      {/* LEFT WING: BRAKE & THROTTLE */}
      <div className="flex items-end gap-3 px-3.5 py-2.5 pr-7 -mr-5 rounded-l-xl bg-[#0c121a]/86 border border-white/15 border-r-0 shadow-[0_10px_28px_rgba(0,0,0,0.45)]">
        <div className="flex flex-col items-center gap-1">
          <span className="text-[9px] font-semibold tracking-wider text-[#cbd5e1]">BRAKE</span>
          <div className="relative w-5 h-16 rounded bg-[#141b26] border border-white/15 overflow-hidden flex flex-col justify-end">
            <div
              ref={brakeFillRef}
              className="w-full bg-red-500 transition-[height] duration-75"
              style={{ height: '0%' }}
            />
            <div
              ref={brakePctRef}
              className="absolute inset-x-0 top-1 text-center text-[8px] font-mono-tech font-bold text-white drop-shadow"
            >
              0%
            </div>
          </div>
        </div>

        <div className="flex flex-col items-center gap-1">
          <span className="text-[9px] font-semibold tracking-wider text-[#cbd5e1]">THROTTLE</span>
          <div className="relative w-5 h-16 rounded bg-[#141b26] border border-white/15 overflow-hidden flex flex-col justify-end">
            <div
              ref={throttleFillRef}
              className="w-full bg-emerald-400 transition-[height] duration-75"
              style={{ height: '0%' }}
            />
            <div
              ref={throttlePctRef}
              className="absolute inset-x-0 top-1 text-center text-[8px] font-mono-tech font-bold text-white drop-shadow"
            >
              0%
            </div>
          </div>
        </div>
      </div>

      {/* CENTER CIRCULAR SPEEDOMETER */}
      <div className="relative z-10">{renderCircularSpeedo('w-44 h-44')}</div>

      {/* RIGHT WING: 4-WHEEL TYRE SCHEMATIC */}
      <div className="flex flex-col items-center justify-center px-3.5 py-2.5 pl-7 -ml-5 rounded-r-xl bg-[#0c121a]/86 border border-white/15 border-l-0 shadow-[0_10px_28px_rgba(0,0,0,0.45)] min-w-[184px]">
        <div className="text-[9px] font-semibold tracking-wider text-[#cbd5e1] mb-1.5 uppercase">
          TYRE STATUS
        </div>
        <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-x-2 gap-y-2 text-[9px] font-mono-tech tabular-nums">
          <div className="text-right text-[#cbd5e1]">
            FL: <span className="text-emerald-300 font-semibold">{Math.round(temps[0])}°</span>
            <span className="text-[#8e95a3] ml-1">{Math.round(wears[0])}%</span>
          </div>
          {/* Mini top-down car chassis */}
          <div className="row-span-2 flex flex-col items-center justify-between h-12 w-7 relative">
            <div className="flex justify-between w-full">
              <span className="w-1.5 h-3.5 rounded-sm bg-emerald-400" />
              <span className="w-1.5 h-3.5 rounded-sm bg-emerald-400" />
            </div>
            <div className="w-2.5 h-8 rounded bg-white/30" />
            <div className="flex justify-between w-full">
              <span className="w-1.5 h-3.5 rounded-sm bg-emerald-400" />
              <span className="w-1.5 h-3.5 rounded-sm bg-emerald-400" />
            </div>
          </div>
          <div className="text-left text-[#cbd5e1]">
            FR: <span className="text-emerald-300 font-semibold">{Math.round(temps[1])}°</span>
            <span className="text-[#8e95a3] ml-1">{Math.round(wears[1])}%</span>
          </div>

          <div className="text-right text-[#cbd5e1]">
            RL: <span className="text-emerald-300 font-semibold">{Math.round(temps[2])}°</span>
            <span className="text-[#8e95a3] ml-1">{Math.round(wears[2])}%</span>
          </div>
          <div className="text-left text-[#cbd5e1]">
            RR: <span className="text-emerald-300 font-semibold">{Math.round(temps[3])}°</span>
            <span className="text-[#8e95a3] ml-1">{Math.round(wears[3])}%</span>
          </div>
        </div>
      </div>
    </div>
  );
};
