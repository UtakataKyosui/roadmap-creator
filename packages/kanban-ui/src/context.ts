"use client";

import { createContext, useContext } from "react";
import type { KanbanLabels } from "./labels";
import type { KanbanMoveCommand } from "./types";

export type KanbanContextValue = {
  labels: KanbanLabels;
  // 移動中か disabled で、次の移動を受け付けない。
  locked: boolean;
  // ドラッグ中。画面は仮の並びで、そこから位置を数えると違う場所へ送るため、ボタンは受け付けない。
  dragging: boolean;
  itemLabel: (itemId: string) => string;
  columnTitle: (columnId: string) => string;
  // 画面に出している並び（ドラッグ中と保存中は移動後）での、列の枚数。
  count: (columnId: string) => number;
  position: (itemId: string) => { columnId: string; index: number; total: number } | null;
  move: (move: KanbanMoveCommand) => void;
  retry: () => void;
  keyboardDragging: boolean;
  pendingId: string | null;
  failure: KanbanMoveCommand | null;
};

export const KanbanContext = createContext<KanbanContextValue | null>(null);
export const ColumnContext = createContext<string | null>(null);
export const CardContext = createContext<{
  itemId: string;
  handleRef: (element: Element | null) => void;
} | null>(null);

const required = <Value>(value: Value | null, parent: string): Value => {
  if (value === null) throw new Error(`${parent} の中で使ってください。`);
  return value;
};

export const useKanbanContext = () => required(useContext(KanbanContext), "Kanban");
export const useColumnId = () => required(useContext(ColumnContext), "KanbanColumn");
export const useCardContext = () => required(useContext(CardContext), "KanbanCard");
