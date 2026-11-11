// The pattern being typed in an add or edit field: its preview `match` set lights up rows in the tree.
import { signal } from '@preact/signals';
import type { Bits } from '../../../shared/model';

export const draftMatch = signal<Bits | undefined>(undefined);
