import { CheckIcon, CopyIcon } from "lucide-react";
import {
  type MouseEvent,
  type ReactElement,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { copyTextToClipboard } from "@/lib/clipboard";
import { cn } from "@/lib/utils";

interface CopyButtonProps {
  readonly value: string;
  readonly label?: string;
  readonly className?: string;
  readonly successMessage?: string;
  readonly successDescription?: string;
  readonly tooltipSide?: "top" | "right" | "bottom" | "left";
  readonly render?: (state: CopyButtonRenderState) => ReactElement;
}

interface CopyButtonRenderState {
  readonly copied: boolean;
  readonly icon: ReactElement;
}

function CopyButton({
  value,
  label = "Copy",
  className,
  successMessage = "Copied to clipboard",
  successDescription,
  tooltipSide = "right",
  render,
}: CopyButtonProps): ReactElement {
  const [copied, setCopied] = useState(false);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    return () => clearTimeout(timeoutRef.current);
  }, []);

  const handleCopy = useCallback(
    async (e: MouseEvent<HTMLElement>) => {
      e.stopPropagation();
      try {
        await copyTextToClipboard(value);
        setCopied(true);
        toast.success(successMessage, {
          description: successDescription,
        });
        clearTimeout(timeoutRef.current);
        timeoutRef.current = setTimeout(() => setCopied(false), 1500);
      } catch {
        toast.error("Failed to copy");
      }
    },
    [successDescription, successMessage, value],
  );

  const icon = copied ? (
    <CheckIcon className="size-3 text-success" />
  ) : (
    <CopyIcon className="size-3" />
  );
  const trigger = render?.({ copied, icon });

  return (
    <Tooltip>
      <TooltipTrigger
        className={
          trigger
            ? undefined
            : cn(
                "relative inline-flex size-6 items-center justify-center rounded-[var(--miravo-radius-tight)] text-muted-foreground hover:bg-muted hover:text-foreground before:absolute before:inset-[-10px] before:content-['']",
                className,
              )
        }
        onClick={handleCopy}
        closeOnClick={false}
        aria-label={label}
        render={trigger}
      >
        {icon}
      </TooltipTrigger>
      <TooltipContent side={tooltipSide}>{copied ? "Copied!" : label}</TooltipContent>
    </Tooltip>
  );
}

export { CopyButton };
