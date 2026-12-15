<script lang="ts" module>
  import { type VariantProps, tv } from "tailwind-variants";
  import { cn, type WithElementRef } from "./utils";
  import type { HTMLButtonAttributes } from "svelte/elements";

  const buttonVariants = tv({
    base: "inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-md border border-solid text-[12px] font-medium select-none motion-safe:transition-colors [&_svg]:shrink-0",
    variants: {
      variant: {
        default: "border-transparent bg-primary text-primary-foreground enabled:hover:bg-primary-hover",
        outline: "border-border bg-sidebar enabled:hover:bg-muted",
        ghost: "border-transparent bg-transparent enabled:hover:bg-muted",
      },
      size: {
        default: "h-[34px] px-3",
        icon: "size-8 p-0",
      },
    },
  });

  type ButtonVariant = VariantProps<typeof buttonVariants>["variant"];
  type ButtonSize = VariantProps<typeof buttonVariants>["size"];

  type ButtonProps = WithElementRef<HTMLButtonAttributes, HTMLButtonElement> & {
    variant?: ButtonVariant;
    size?: ButtonSize;
  };
</script>

<script lang="ts">
  let {
    class: className,
    variant = "default",
    size = "default",
    ref = $bindable(null),
    type = "button",
    disabled,
    children,
    ...restProps
  }: ButtonProps = $props();
</script>

<button
  bind:this={ref}
  data-slot="button"
  class={cn(buttonVariants({ variant, size }), className)}
  {type}
  {disabled}
  {...restProps}
>
  {@render children?.()}
</button>
