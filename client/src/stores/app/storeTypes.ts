import type { Mutate, StoreApi } from 'zustand';
import type { AppState } from '../types';

export type AppStore = Mutate<StoreApi<AppState>, [['zustand/subscribeWithSelector', never]]>;
