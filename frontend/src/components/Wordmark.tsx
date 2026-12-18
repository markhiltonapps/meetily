import { Atom } from 'lucide-react';
import { cn } from '@/lib/utils';
import { BRAND } from '@/lib/brand';

interface WordmarkProps {
  className?: string;
  /** Show the teal atom mark before the wordmark. */
  withMark?: boolean;
}

/**
 * Brand wordmark: Space Mono, uppercase, wide tracking, with the underscore
 * always in burnt orange (brand rule: the underscore is never the text colour).
 */
export function Wordmark({ className, withMark = true }: WordmarkProps) {
  return (
    <span className={cn('inline-flex items-center gap-2 font-display font-bold uppercase tracking-[0.1em] text-brand-ink', className)}>
      {withMark && <BrandMark className="h-[1.4em] w-[1.4em]" />}
      <span>
        {BRAND.wordmarkPrefix}
        <span className="text-brand-orange">_</span>
        {BRAND.wordmarkSuffix}
      </span>
    </span>
  );
}

/** The atom mark: Lucide Atom in teal. Turns 180° on hover, never spins fast. */
export function BrandMark({ className }: { className?: string }) {
  return (
    <Atom
      aria-hidden="true"
      className={cn('shrink-0 text-brand-teal transition-transform duration-500 group-hover:rotate-180', className)}
    />
  );
}
