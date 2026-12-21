import { Minus } from 'lucide-react';
import type { TaskTag } from '../lib/types.ts';
import '../task-tags.css';

export const palette = [
  'Red',
  'Amber',
  'Green',
  'Teal',
  'Blue',
  'Violet',
  'Pink',
  'Gray',
];
export function Pill({ tag }: { tag: TaskTag }) {
  return (
    <span className="tag-pill" data-color={tag.color}>
      {tag.id === 'none' ? <Minus size={13} /> : <i className="color-dot" />}
      <span>{tag.name}</span>
    </span>
  );
}
