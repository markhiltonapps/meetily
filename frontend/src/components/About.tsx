import React, { useState, useEffect } from "react";
import { invoke } from '@tauri-apps/api/core';
import { getVersion } from '@tauri-apps/api/app';
import { Wordmark } from './Wordmark';
import { Mascot } from './Mascot';
import { BRAND } from '@/lib/brand';
import AnalyticsConsentSwitch from "./AnalyticsConsentSwitch";
import { UpdateDialog } from "./UpdateDialog";
import { updateService, UpdateInfo } from '@/services/updateService';
import { Button } from './ui/button';
import { Loader2, CheckCircle2 } from 'lucide-react';
import { toast } from 'sonner';


const MIT_NOTICE = `MIT License

Copyright (c) 2024 Zackriya Solutions

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`;

export function About() {
    const [currentVersion, setCurrentVersion] = useState<string>('0.5.3');
    const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
    const [isChecking, setIsChecking] = useState(false);
    const [showUpdateDialog, setShowUpdateDialog] = useState(false);

    useEffect(() => {
        // Get current version on mount
        getVersion().then(setCurrentVersion).catch(console.error);
    }, []);

    const handleWebsiteClick = async () => {
        try {
            await invoke('open_external_url', { url: BRAND.websiteUrl });
        } catch (error) {
            console.error('Failed to open link:', error);
        }
    };

    const handleCheckForUpdates = async () => {
        setIsChecking(true);
        try {
            const info = await updateService.checkForUpdates(true);
            setUpdateInfo(info);
            if (info.available) {
                setShowUpdateDialog(true);
            } else {
                toast.success('You are running the latest version');
            }
        } catch (error: any) {
            console.error('Failed to check for updates:', error);
            toast.error('Failed to check for updates: ' + (error.message || 'Unknown error'));
        } finally {
            setIsChecking(false);
        }
    };

    return (
        <div className="p-4 space-y-4 h-[80vh] overflow-y-auto">
            {/* Compact Header */}
            <div className="text-center">
                <Mascot size={88} animate className="mx-auto mb-2" />
                <div className="mb-2 text-lg">
                    <Wordmark />
                </div>
                <span className="font-display text-xs uppercase tracking-[0.2em] text-brand-teal-ink">v{currentVersion}</span>
                <p className="mt-1 text-gray-600">
                    Meeting notes and summaries that stay on your machine.
                </p>
                <div className="mt-3">
                    <Button
                        onClick={handleCheckForUpdates}
                        disabled={isChecking}
                        variant="outline"
                        size="sm"
                        className="text-xs"
                    >
                        {isChecking ? (
                            <>
                                <Loader2 className="h-3 w-3 mr-2 animate-spin" />
                                Checking...
                            </>
                        ) : (
                            <>
                                <CheckCircle2 className="h-3 w-3 mr-2" />
                                Check for Updates
                            </>
                        )}
                    </Button>
                    {updateInfo?.available && (
                        <div className="mt-2 text-xs text-brand-teal-ink">
                            Update available: v{updateInfo.version}
                        </div>
                    )}
                </div>
            </div>

            {/* Features Grid - Compact */}
            <div className="space-y-3">
                <h2 className="font-display text-sm font-bold uppercase tracking-[0.08em] text-gray-800">What {BRAND.productName} does</h2>
                <div className="grid grid-cols-2 gap-3">
                    {[
                        ['Private by default', 'Recordings, transcripts and summaries are stored on this device.'],
                        ['Any model', 'Run local models, or connect the AI provider you already use.'],
                        ['No per-minute bills', 'Local transcription costs nothing per meeting.'],
                        ['Works with any call', 'Google Meet, Zoom, Teams, or a room with a microphone.'],
                    ].map(([title, body]) => (
                        <div key={title} className="rounded-xl border-2 border-brand-border bg-brand-plate p-3 shadow-plate">
                            <h3 className="mb-1 font-display text-xs font-bold uppercase tracking-[0.08em] text-gray-900">{title}</h3>
                            <p className="text-xs leading-relaxed text-gray-600">{body}</p>
                        </div>
                    ))}
                </div>
            </div>

            {/* Company Section */}
            <div className="text-center space-y-2">
                <h3 className="font-display text-sm font-bold uppercase tracking-[0.08em] text-gray-800">Need it custom-built?</h3>
                <p className="text-sm text-gray-600">
                    {BRAND.companyName} builds custom AI software and the hardware it runs on.
                </p>
                <button
                    onClick={handleWebsiteClick}
                    className="inline-flex items-center rounded-xl bg-brand-orange px-4 py-2 font-display text-xs font-bold uppercase tracking-[0.1em] text-brand-cream shadow-plate transition-transform hover:-translate-x-0.5 hover:-translate-y-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-teal"
                >
                    Visit {BRAND.companyName}
                </button>
                <p className="text-xs text-gray-500">
                    Support: <span className="select-all font-medium text-gray-700">{BRAND.supportEmail}</span>
                </p>
            </div>

            {/* Footer - Compact */}
            <div className="pt-2 border-t border-gray-200 text-center space-y-1">
                <p className="font-display text-[11px] uppercase tracking-[0.2em] text-brand-orange-ink">
                    ★ {BRAND.tagline} ★
                </p>
                <p className="text-xs text-gray-500">
                    © {new Date().getFullYear()} {BRAND.companyName}. All rights reserved.
                </p>
                <details className="text-left text-xs text-gray-500">
                    <summary className="cursor-pointer text-center">Open-source notices</summary>
                    <p className="mt-2">
                        {BRAND.productName} includes software from Meetily, licensed under the MIT License:
                    </p>
                    <pre className="mt-2 whitespace-pre-wrap rounded-lg border border-brand-border bg-brand-plate p-2 font-sans text-[11px] leading-snug text-gray-600">{MIT_NOTICE}</pre>
                </details>
            </div>
            <AnalyticsConsentSwitch />

            {/* Update Dialog */}
            <UpdateDialog
                open={showUpdateDialog}
                onOpenChange={setShowUpdateDialog}
                updateInfo={updateInfo}
            />
        </div>

    )
}