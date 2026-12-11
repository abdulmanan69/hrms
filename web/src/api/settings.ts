/** Typed fetchers for company-wide settings. Paths are relative to /api/v1. */
import { api } from '../lib/api';

/** Same names as server/src/services/lists.ts */
export type ListName =
  | 'candidateSources'
  | 'rejectReasons'
  | 'deactivationReasons'
  | 'banks'
  | 'saleVoidReasons'
  | 'attendanceNotes'
  | 'loanPurposes'
  | 'cities'
  | 'provinces';

export type Lists = Record<ListName, string[]>;

export interface ListsView {
  lists: Lists;
  defaults: Lists;
  /** lists the signed-in user may add a value to from a form */
  addable: ListName[];
}

export const LIST_MAX_ITEMS = 200;
export const LIST_MAX_LENGTH = 80;

export const listsKey = ['settings', 'lists'] as const;

export const settingsApi = {
  lists: () => api<ListsView>('/settings/lists'),
  saveLists: (lists: Partial<Lists>) => api<ListsView>('/settings/lists', { method: 'PUT', body: lists }),
  addListItem: (name: ListName, value: string) => api<ListsView>(`/settings/lists/${name}/items`, { method: 'POST', body: { value } }),
};
