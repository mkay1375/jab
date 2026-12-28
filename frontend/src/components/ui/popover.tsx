import { Popover as Primitive } from '@base-ui/react/popover';
import { cn } from 'cn';

export const Popover = Primitive.Root;
export const PopoverTrigger = Primitive.Trigger;
export const PopoverClose = Primitive.Close;

export function PopoverContent({
  container,
  className,
  side,
  sideOffset = 6,
  align = 'start',
  ...props
}: Primitive.Popup.Props &
  Pick<Primitive.Portal.Props, 'container'> &
  Pick<Primitive.Positioner.Props, 'side' | 'sideOffset' | 'align'>) {
  return (
    <Primitive.Portal container={container}>
      <Primitive.Positioner
        className="z-50"
        side={side}
        sideOffset={sideOffset}
        align={align}
      >
        <Primitive.Popup
          data-slot="popover-content"
          className={cn(
            'rounded-xl border border-(--line) bg-(--surface) text-(--ink) shadow-(--shadow) outline-none',
            className,
          )}
          {...props}
        />
      </Primitive.Positioner>
    </Primitive.Portal>
  );
}
