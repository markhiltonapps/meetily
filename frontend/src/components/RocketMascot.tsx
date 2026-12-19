'use client';

import { useEffect, useId, useState } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { SleepZs, useBlink } from './Mascot';
import { useIdle } from '@/lib/mascot-mood';

/**
 * The mascot flies in on its rocket packs, hovers, then waves.
 *
 * The fly-in plays once per app launch: coming back to Home later starts
 * with the mascot already hovering. People who ask their system for reduced
 * motion get the waving pose standing still.
 *
 * Pose images live in `public/`. Nozzle points are in each image's own pixels
 * and mark where the flames come out.
 */

let hasFlownIn = false;

interface Pose {
  src: string;
  /** The same pose with the eyes closed, for blinking. */
  blinkSrc: string;
  width: number;
  height: number;
  nozzles: [number, number][];
}

const FLYING: Pose = {
  src: '/mascot-rocket-fly.png',
  blinkSrc: '/mascot-rocket-fly-blink.png',
  width: 378,
  height: 440,
  nozzles: [
    [87, 358],
    [308, 358],
  ],
};

const WAVING: Pose = {
  src: '/mascot-rocket-wave.png',
  blinkSrc: '/mascot-rocket-wave-blink.png',
  width: 334,
  height: 423,
  nozzles: [
    [39, 318],
    [244, 313],
  ],
};

/** Extra room below the flying pose so the flames are not cut off. */
const FLAME_ROOM = 70;

type Phase = 'arriving' | 'hovering' | 'waving';

/** How long the mascot hovers in its flying pose before it waves. */
const HOVER_BEFORE_WAVE_MS = 1400;

interface RocketMascotProps {
  /** Height of the mascot in pixels (the flames hang below this). */
  height?: number;
  className?: string;
}

export function RocketMascot({ height = 150, className }: RocketMascotProps) {
  const reduceMotion = useReducedMotion();
  const [phase, setPhase] = useState<Phase>(() => (hasFlownIn ? 'waving' : 'arriving'));
  // Left alone for a while, it dozes off mid-air with its eyes shut.
  const asleep = useIdle(phase === 'waving');
  const blinking = useBlink(phase !== 'arriving' && !asleep) || asleep;

  useEffect(() => {
    hasFlownIn = true;
  }, []);

  useEffect(() => {
    if (phase !== 'hovering') return;
    const timer = window.setTimeout(() => setPhase('waving'), HOVER_BEFORE_WAVE_MS);
    return () => window.clearTimeout(timer);
  }, [phase]);

  const scale = height / FLYING.height;
  const stageWidth = FLYING.width * scale;
  const stageHeight = (FLYING.height + FLAME_ROOM) * scale;

  if (reduceMotion) {
    return (
      <div
        aria-hidden
        className={className}
        style={{ width: stageWidth, height: stageHeight, position: 'relative' }}
      >
        <PoseLayer pose={WAVING} scale={scale} visible flames={false} blinking={false} />
      </div>
    );
  }

  const arriving = phase === 'arriving';
  const flameStrength = arriving ? 1.45 : phase === 'hovering' ? 1 : asleep ? 0.5 : 0.75;

  return (
    <div
      aria-hidden
      className={className}
      style={{ width: stageWidth, height: stageHeight, position: 'relative' }}
    >
      <motion.div
        className="absolute inset-0"
        initial={arriving ? { x: -520, y: -20, rotate: 14 } : false}
        animate={
          arriving
            ? { x: [-520, -180, 16, 0], y: [-20, -38, -10, 0], rotate: [14, 10, -5, 0] }
            : { x: 0, y: 0, rotate: 0 }
        }
        transition={
          arriving
            ? { duration: 1.9, times: [0, 0.4, 0.78, 1], ease: ['easeOut', 'easeInOut', 'easeInOut'] }
            : { duration: 0 }
        }
        onAnimationComplete={() => {
          if (arriving) setPhase('hovering');
        }}
      >
        <motion.div
          className="absolute inset-0"
          animate={arriving ? { y: 0 } : { y: [0, -8, 0] }}
          transition={arriving ? { duration: 0 } : { duration: 2.6, ease: 'easeInOut', repeat: Infinity }}
        >
          <PoseLayer pose={FLYING} scale={scale} visible={phase !== 'waving'} flames flameStrength={flameStrength} blinking={blinking} />
          <PoseLayer pose={WAVING} scale={scale} visible={phase === 'waving'} flames flameStrength={flameStrength} blinking={blinking} />
          {asleep && <SleepZs size={height} className="right-[6%] top-0" />}
        </motion.div>
      </motion.div>
    </div>
  );
}

function PoseLayer({
  pose,
  scale,
  visible,
  flames,
  flameStrength = 1,
  blinking,
}: {
  pose: Pose;
  scale: number;
  visible: boolean;
  flames: boolean;
  flameStrength?: number;
  blinking: boolean;
}) {
  // Both poses share the flying pose's frame: centred, feet on the same line.
  const left = ((FLYING.width - pose.width) / 2) * scale;
  const top = (FLYING.height - pose.height) * scale;

  return (
    <motion.div
      className="absolute"
      style={{ left, top, width: pose.width * scale, height: pose.height * scale }}
      initial={false}
      animate={{ opacity: visible ? 1 : 0 }}
      transition={{ duration: 0.35, ease: 'easeOut' }}
    >
      {flames &&
        pose.nozzles.map(([x, y], index) => (
          <Flame key={index} x={x * scale} y={y * scale} size={scale} strength={flameStrength} delay={index * 0.13} />
        ))}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={pose.src}
        alt=""
        width={pose.width * scale}
        height={pose.height * scale}
        draggable={false}
        className="relative select-none"
      />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={pose.blinkSrc}
        alt=""
        width={pose.width * scale}
        height={pose.height * scale}
        draggable={false}
        className="absolute left-0 top-0 select-none"
        style={{ opacity: blinking ? 1 : 0 }}
      />
    </motion.div>
  );
}

function Flame({
  x,
  y,
  size,
  strength,
  delay,
}: {
  x: number;
  y: number;
  size: number;
  strength: number;
  delay: number;
}) {
  const gradientId = `flame${useId().replace(/:/g, '')}`;
  const width = 30 * size;
  const height = 80 * size;

  return (
    <div
      className="absolute"
      style={{
        left: x - width / 2,
        top: y - 6 * size,
        width,
        height,
        transformOrigin: '50% 0%',
        transform: `scale(${strength})`,
        transition: 'transform 0.5s ease-out',
      }}
    >
      <motion.svg
        viewBox="0 0 30 80"
        width={width}
        height={height}
        style={{ transformOrigin: '50% 0%', filter: 'blur(0.4px)' }}
        animate={{
          scaleY: [1, 0.8, 1.12, 0.88, 1],
          scaleX: [1, 1.08, 0.94, 1.05, 1],
          opacity: [0.95, 0.8, 1, 0.85, 0.95],
        }}
        transition={{ duration: 0.42, ease: 'linear', repeat: Infinity, delay }}
      >
        <defs>
          <radialGradient id={gradientId} cx="50%" cy="8%" r="95%">
            <stop offset="0%" stopColor="#fffbea" />
            <stop offset="22%" stopColor="#ffd36b" />
            <stop offset="55%" stopColor="#ff8a3d" stopOpacity="0.9" />
            <stop offset="100%" stopColor="#ff5a1f" stopOpacity="0" />
          </radialGradient>
        </defs>
        <path d="M15 0 C 27 8, 25 38, 15 80 C 5 38, 3 8, 15 0 Z" fill={`url(#${gradientId})`} />
      </motion.svg>
    </div>
  );
}
