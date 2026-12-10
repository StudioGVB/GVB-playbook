import { useEffect } from "react";
import { useTheme } from "next-themes";
import { Toaster as Sonner, toast } from "sonner";

type ToasterProps = React.ComponentProps<typeof Sonner>;

const Toaster = ({ ...props }: ToasterProps) => {
  const { theme = "system" } = useTheme();

  // Guarantee effortless mobile dismissal on iOS/Android PWAs:
  // If a user taps or flicks a notification banner (outside an action/cancel button),
  // dismiss it immediately so it never blocks content behind it.
  useEffect(() => {
    let startX = 0;
    let startY = 0;
    let activeToastEl: HTMLElement | null = null;

    const handleTouchStart = (e: TouchEvent) => {
      const target = e.target as HTMLElement | null;
      const toastEl = target?.closest("[data-sonner-toast]") as HTMLElement | null;
      if (!toastEl || target?.closest("button, a")) {
        activeToastEl = null;
        return;
      }
      activeToastEl = toastEl;
      startX = e.touches[0]?.clientX ?? 0;
      startY = e.touches[0]?.clientY ?? 0;
    };

    const handleTouchEnd = (e: TouchEvent) => {
      if (!activeToastEl) return;
      const touch = e.changedTouches[0];
      const dx = (touch?.clientX ?? startX) - startX;
      const dy = (touch?.clientY ?? startY) - startY;
      const isSwipe = Math.abs(dx) > 24 || dy < -20;
      const isTap = Math.abs(dx) < 10 && Math.abs(dy) < 10;

      if (isSwipe || isTap) {
        // Trigger Sonner's native close button if present, otherwise dismiss all active toasts
        const closeBtn = activeToastEl.querySelector("[data-close-button]") as HTMLButtonElement | null;
        if (closeBtn) {
          closeBtn.click();
        } else {
          toast.dismiss();
        }
      }
      activeToastEl = null;
    };

    document.addEventListener("touchstart", handleTouchStart, { passive: true });
    document.addEventListener("touchend", handleTouchEnd, { passive: true });
    return () => {
      document.removeEventListener("touchstart", handleTouchStart);
      document.removeEventListener("touchend", handleTouchEnd);
    };
  }, []);

  return (
    <Sonner
      theme={theme as ToasterProps["theme"]}
      className="toaster group"
      position="top-center"
      closeButton
      duration={2800}
      swipeDirections={["top", "left", "right"]}
      mobileOffset={{ top: "max(12px, env(safe-area-inset-top))" }}
      toastOptions={{
        classNames: {
          toast:
            "group toast touch-none select-none cursor-grab active:cursor-grabbing group-[.toaster]:bg-background group-[.toaster]:text-foreground group-[.toaster]:border-border group-[.toaster]:shadow-lg",
          description: "group-[.toast]:text-muted-foreground",
          actionButton: "group-[.toast]:bg-primary group-[.toast]:text-primary-foreground",
          cancelButton: "group-[.toast]:bg-muted group-[.toast]:text-muted-foreground",
          closeButton:
            "group-[.toast]:bg-background group-[.toast]:text-foreground group-[.toast]:border-border",
        },
      }}
      {...props}
    />
  );
};

export { Toaster, toast };
