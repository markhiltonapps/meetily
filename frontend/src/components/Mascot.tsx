import { BRAND } from '@/lib/brand';
import { cn } from '@/lib/utils';

interface MascotProps {
  /** Rendered width and height in pixels. */
  size?: number;
  className?: string;
  /** Gentle floating motion (skipped when the user prefers reduced motion). */
  animate?: boolean;
  /** Set when the mascot is purely decorative next to text that says the same thing. */
  decorative?: boolean;
}

export function Mascot({ size = 96, className, animate = false, decorative = true }: MascotProps) {
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={BRAND.mascotSrc}
      alt={decorative ? '' : BRAND.mascotAlt}
      aria-hidden={decorative ? true : undefined}
      width={size}
      height={size}
      draggable={false}
      className={cn('select-none', animate && 'motion-safe:animate-mascot-float', className)}
    />
  );
}
