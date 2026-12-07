import { X } from "lucide-react";
import { useTranslation } from "react-i18next";
import liratekIcon from "@/assets/brand/liratek-icon.png";

interface ReviewPromptCardProps {
  isOpen: boolean;
  onReview: () => void;
  onLater: () => void;
  onNeverAgain: () => void;
}

/**
 * LIRA-414 — "Enjoying LiraTek?" card in the bottom corner. No backdrop: it
 * never blocks the page, so the cashier can keep working and answer later.
 * z-40 keeps it UNDER every modal (z-50 and up): saving a Checkpoint inside
 * the "all drawers" window shows the card, and above that window it covered
 * the window's own Done button. Behind the backdrop it waits until the
 * window closes.
 */
export function ReviewPromptCard({
  isOpen,
  onReview,
  onLater,
  onNeverAgain,
}: ReviewPromptCardProps) {
  const { t } = useTranslation("layout");
  if (!isOpen) return null;

  return (
    <div
      role="dialog"
      aria-labelledby="review-prompt-title"
      data-testid="review-prompt-card"
      className="fixed bottom-6 end-6 z-40 w-96 max-w-[calc(100vw-3rem)] bg-slate-900 border border-slate-700 rounded-2xl shadow-2xl"
    >
      <div className="flex items-start gap-3 px-5 pt-4">
        <img
          src={liratekIcon}
          alt=""
          className="w-10 h-10 rounded-xl shrink-0"
        />
        <div className="flex-1 min-w-0">
          <h2
            id="review-prompt-title"
            className="text-base font-bold text-white"
          >
            {t("reviewPrompt.title")}
          </h2>
          <p className="text-sm text-slate-400 mt-1">
            {t("reviewPrompt.body")}
          </p>
        </div>
        <button
          type="button"
          onClick={onLater}
          aria-label={t("reviewPrompt.close")}
          title={t("reviewPrompt.close")}
          className="p-1 text-slate-400 hover:text-white rounded-lg hover:bg-slate-800 transition-colors"
        >
          <X size={16} />
        </button>
      </div>
      <div className="flex items-center justify-between gap-2 px-5 py-4">
        <button
          type="button"
          onClick={onNeverAgain}
          className="text-xs text-slate-500 hover:text-white transition-colors"
        >
          {t("reviewPrompt.neverAgain")}
        </button>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={onLater}
            className="px-3 py-2 rounded-lg text-sm text-slate-300 hover:bg-slate-800 transition-colors"
          >
            {t("reviewPrompt.later")}
          </button>
          <button
            type="button"
            onClick={onReview}
            className="px-4 py-2 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-sm font-bold shadow-lg shadow-violet-900/20 transition-colors"
          >
            {t("reviewPrompt.review")}
          </button>
        </div>
      </div>
    </div>
  );
}
