"use client"

import { useTheme } from "next-themes"
import { toast, Toaster as Sonner, type ToasterProps } from "sonner"
import { CircleCheckIcon, InfoIcon, TriangleAlertIcon, OctagonXIcon, Loader2Icon } from "lucide-react"

/** How long an error toast stays (others keep sonner's 4 s): long enough to read why and press its button. */
export const ERROR_TOAST_MS = 8000

// Every toast.error in the app stays ERROR_TOAST_MS unless it sets its own duration (sonner has no per-type default).
type ErrorToast = typeof toast.error & { longer?: true }
if (!(toast.error as ErrorToast).longer) {
  const plain = toast.error
  const longer: ErrorToast = (message, data) => plain(message, { duration: ERROR_TOAST_MS, ...data })
  longer.longer = true
  toast.error = longer
}

const Toaster = ({ ...props }: ToasterProps) => {
  const { theme = "system" } = useTheme()

  return (
    <Sonner
      theme={theme as ToasterProps["theme"]}
      className="toaster group"
      closeButton
      icons={{
        success: (
          <CircleCheckIcon className="size-4" />
        ),
        info: (
          <InfoIcon className="size-4" />
        ),
        warning: (
          <TriangleAlertIcon className="size-4" />
        ),
        error: (
          <OctagonXIcon className="size-4" />
        ),
        loading: (
          <Loader2Icon className="size-4 animate-spin" />
        ),
      }}
      style={
        {
          "--normal-bg": "var(--popover)",
          "--normal-text": "var(--popover-foreground)",
          "--normal-border": "var(--border)",
          "--border-radius": "var(--radius)",
        } as React.CSSProperties
      }
      toastOptions={{
        classNames: {
          toast: "cn-toast",
        },
        closeButtonAriaLabel: "Dismiss",
      }}
      {...props}
    />
  )
}

export { Toaster }
