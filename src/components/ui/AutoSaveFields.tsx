'use client';

import { useState, type ComponentProps } from 'react';
import { Input } from './Input';
import { TextInput } from './inputs/TextInput';
import { Textarea } from './inputs/Textarea';

/**
 * Keep typing against the literal field contents while the form accepts
 * normalized server values. On blur the form owns the display again, including
 * any newer unsaved edit or validation error. No extra save is needed.
 */
export function useEditingText(value: string, onChange?: (text: string) => void) {
  const [typed, setTyped] = useState<string>();
  return {
    value: typed ?? value,
    onChange(text: string) {
      setTyped(text);
      onChange?.(text);
    },
    onBlur() { setTyped(undefined); },
  };
}

export function AutoSaveInput({ value, onChange, onBlur, ...props }: ComponentProps<typeof Input> & { value: string }) {
  const field = useEditingText(value);
  return <Input {...props} value={field.value} onChange={e => {
    field.onChange(e.currentTarget.value);
    onChange?.(e);
  }} onBlur={e => { field.onBlur(); onBlur?.(e); }} />;
}

export function AutoSaveTextInput({ value, onChange, onBlur, ...props }: ComponentProps<typeof TextInput>) {
  const field = useEditingText(value ?? '', onChange);
  return <TextInput {...props} {...field} onBlur={e => { field.onBlur(); onBlur?.(e); }} />;
}

export function AutoSaveTextarea({ value, onChange, onBlur, ...props }: ComponentProps<typeof Textarea>) {
  const field = useEditingText(value ?? '', onChange);
  return <Textarea {...props} {...field} onBlur={e => { field.onBlur(); onBlur?.(e); }} />;
}
