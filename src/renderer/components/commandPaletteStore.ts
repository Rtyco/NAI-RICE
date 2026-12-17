import { create } from 'zustand';

export const useCommandPalette = create<{ open: boolean }>(() => ({ open: false }));

export function openCommandPalette(): void {
  useCommandPalette.setState({ open: true });
}

export function closeCommandPalette(): void {
  useCommandPalette.setState({ open: false });
}

export function toggleCommandPalette(): void {
  useCommandPalette.setState((state) => ({ open: !state.open }));
}
