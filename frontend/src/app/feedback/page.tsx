'use client';

import { ArrowLeft, ArrowUpRight } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import { BRAND } from '@/lib/brand';
import { Mascot } from '@/components/Mascot';

interface FeedbackCard {
  title: string;
  description: string;
  email?: string;
  links: { label: string; url: string }[];
}

const cards: FeedbackCard[] = [
  {
    title: 'Get help',
    description: `Something not working in ${BRAND.productName}? Email us with what you were doing and your app version (shown in About).`,
    email: BRAND.supportEmail,
    links: [{ label: 'Visit our website', url: BRAND.websiteUrl }],
  },
  {
    title: 'Suggest a feature',
    description: `Tell us what would make ${BRAND.productName} more useful in your meetings. We read every message.`,
    email: BRAND.supportEmail,
    links: [],
  },
  {
    title: 'Custom-built for your team',
    description: `${BRAND.companyName} builds custom AI software and the hardware it runs on.`,
    links: [{ label: `Contact ${BRAND.companyName}`, url: BRAND.websiteUrl }],
  },
];

async function openExternalLink(url: string) {
  try {
    await invoke('open_external_url', { url });
  } catch (error) {
    console.error('Failed to open feedback link:', error);
    toast.error('Could not open this link. Please check your default browser and try again.');
  }
}

async function copyEmail(email: string) {
  try {
    await navigator.clipboard.writeText(email);
    toast.success(`Copied ${email}`);
  } catch {
    toast.error(`Could not copy. Our address is ${email}`);
  }
}

export default function FeedbackPage() {
  const router = useRouter();

  return (
    <div className="h-screen overflow-y-auto bg-gray-50">
      <div className="mx-auto w-full max-w-6xl px-8 py-8">
        <button
          type="button"
          onClick={() => router.back()}
          className="flex items-center gap-2 rounded text-gray-600 transition-colors hover:text-gray-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-teal focus-visible:ring-offset-2"
        >
          <ArrowLeft aria-hidden="true" className="h-4 w-4" />
          Back
        </button>
        <div className="mt-6 mb-8 flex items-center gap-4">
          <Mascot size={80} animate />
          <div>
            <p className="font-display text-xs uppercase tracking-[0.25em] text-brand-teal-ink">★ Support ★</p>
            <h1 className="mt-2 font-display text-2xl font-bold uppercase tracking-[0.02em] text-gray-900">Send feedback</h1>
          </div>
        </div>

        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,300px),1fr))] gap-5">
          {cards.map(card => (
            <article key={card.title} className="flex min-h-40 flex-col rounded-xl border-2 border-brand-border bg-brand-plate p-5 pb-3 shadow-plate">
              <h2 className="font-display text-sm font-bold uppercase leading-6 tracking-[0.08em] text-gray-900">{card.title}</h2>
              <p className="mt-2 text-sm leading-5 text-gray-600">{card.description}</p>
              <div className="mt-auto flex flex-wrap items-center gap-x-6">
                {card.email && (
                  <button
                    type="button"
                    onClick={() => void copyEmail(card.email!)}
                    title="Copy email address"
                    className="inline-flex min-h-11 items-center rounded font-display text-xs font-bold uppercase tracking-[0.1em] text-brand-teal-ink transition-colors hover:text-gray-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-teal focus-visible:ring-offset-2"
                  >
                    {card.email}
                  </button>
                )}
                {card.links.map(link => (
                  <button
                    key={link.url}
                    type="button"
                    onClick={() => void openExternalLink(link.url)}
                    className="inline-flex min-h-11 items-center justify-center gap-1 rounded font-display text-xs font-bold uppercase tracking-[0.1em] text-brand-teal-ink transition-colors hover:text-gray-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-teal focus-visible:ring-offset-2"
                  >
                    {link.label}
                    <ArrowUpRight aria-hidden="true" className="h-3 w-3" />
                  </button>
                ))}
              </div>
            </article>
          ))}
        </div>
      </div>
    </div>
  );
}
