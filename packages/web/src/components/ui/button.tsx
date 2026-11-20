import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import * as React from "react";
import { cn } from "@/lib/cn";

const buttonVariants = cva(
  "inline-flex items-center justify-center whitespace-nowrap rounded-[var(--miravo-radius-tight)] text-sm font-semibold transition-[background-color,border-color,color,box-shadow,filter,opacity,transform] duration-[var(--miravo-duration-base)] ease-[var(--miravo-ease)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--miravo-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[color:var(--miravo-background)] disabled:pointer-events-none disabled:opacity-50 motion-reduce:transition-none motion-reduce:hover:transform-none motion-reduce:hover:filter-none",
  {
    variants: {
      variant: {
        default:
          "bg-[color:var(--miravo-primary)] text-[color:var(--miravo-primary-foreground)] hover:-translate-y-px hover:bg-[color:var(--miravo-primary)] hover:brightness-[1.04] hover:shadow-[0_14px_40px_-16px_color-mix(in_oklab,var(--miravo-primary)_55%,transparent),0_0_0_1px_color-mix(in_oklab,var(--miravo-primary)_30%,transparent)] active:translate-y-0",
        destructive:
          "bg-[color:var(--miravo-destructive)] text-[color:var(--miravo-foreground)] hover:opacity-90",
        outline:
          "border border-[color:var(--color-fd-border)] bg-transparent text-[color:var(--miravo-foreground)] hover:bg-[color:var(--color-fd-accent)]",
        secondary:
          "bg-[color:var(--color-fd-accent)] text-[color:var(--miravo-foreground)] hover:bg-[color:color-mix(in_o_k_l_a_b,var(--color-fd-accent)_78%,var(--miravo-foreground))]",
        ghost:
          "text-[color:var(--miravo-muted-foreground)] hover:bg-[color:var(--color-fd-accent)] hover:text-[color:var(--miravo-foreground)]",
        link: "text-[color:var(--miravo-foreground)] underline-offset-4 hover:underline",
      },
      size: {
        default: "h-9 px-4",
        sm: "h-8 px-3 text-xs",
        lg: "h-10 px-5",
        icon: "size-8",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ asChild = false, className, size, variant, ...props }, ref) => {
    const Comp = asChild ? Slot : "button";

    return (
      <Comp className={cn(buttonVariants({ className, size, variant }))} ref={ref} {...props} />
    );
  },
);
Button.displayName = "Button";

export { Button, buttonVariants };
