"use client";

import * as React from "react";
import { Loader2 } from "lucide-react";
import {
  buttonClasses,
  type ButtonSize,
  type ButtonVariant,
} from "./button-styles";

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  loadingLabel?: string;
  touch?: boolean;
  fullWidth?: boolean;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  function Button(
    {
      variant = "secondary",
      size = "md",
      loading = false,
      loadingLabel,
      touch = false,
      fullWidth = false,
      disabled,
      type = "button",
      className,
      children,
      ...rest
    },
    ref,
  ) {
    const isDisabled = Boolean(disabled || loading);
    return (
      <button
        ref={ref}
        type={type}
        disabled={isDisabled}
        aria-busy={loading || undefined}
        className={buttonClasses({ variant, size, touch, fullWidth, className })}
        {...rest}
      >
        {loading ? (
          <>
            <Loader2
              className="h-4 w-4 shrink-0 animate-spin"
              strokeWidth={1.8}
              aria-hidden="true"
            />
            {size === "icon" ? (
              <span className="sr-only">{loadingLabel ?? "处理中"}</span>
            ) : (
              <span>{loadingLabel ?? children}</span>
            )}
          </>
        ) : (
          children
        )}
      </button>
    );
  },
);
