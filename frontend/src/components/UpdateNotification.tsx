import React from 'react';
import { Download } from 'lucide-react';
import { toast } from 'sonner';
import { UpdateInfo } from '@/services/updateService';

let globalShowDialogCallback: (() => void) | null = null;

export function setUpdateDialogCallback(callback: () => void) {
  globalShowDialogCallback = callback;
}

/** One notice per update: a later check replaces it instead of stacking. */
const UPDATE_TOAST_ID = 'app-update-available';

export function showUpdateNotification(updateInfo: UpdateInfo, onUpdateClick?: () => void) {
  const handleClick = () => {
    toast.dismiss(UPDATE_TOAST_ID);
    if (onUpdateClick) {
      onUpdateClick();
    } else if (globalShowDialogCallback) {
      globalShowDialogCallback();
    }
  };

  // Stays until the person acts on it or closes it, so it can't be missed.
  toast(
    <div className="flex w-full items-center justify-between gap-4">
      <div className="flex items-center gap-2.5">
        <Download className="h-5 w-5 shrink-0 text-[#F75A33]" />
        <div>
          <p className="font-medium text-[#291A14]">A new version is ready</p>
          <p className="text-sm text-[#74625A]">Neato_Rewind {updateInfo.version} · takes about a minute</p>
        </div>
      </div>
      <button
        onClick={(e) => {
          e.stopPropagation();
          handleClick();
        }}
        className="shrink-0 rounded-md bg-[#F75A33] px-3 py-1.5 text-sm font-medium text-white hover:bg-[#e04e29]"
      >
        Update now
      </button>
    </div>,
    {
      id: UPDATE_TOAST_ID,
      duration: Infinity,
      position: 'bottom-center',
    }
  );
}
