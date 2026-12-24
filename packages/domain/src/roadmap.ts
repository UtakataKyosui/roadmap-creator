import {
  createRoadmapBodyDescriptionMax,
  createRoadmapBodyNameMax,
} from "@roadmapper/api-contract/zod/roadmaps/roadmaps.zod";
import { hasValidDateRange, inclusiveDays, parseCalendarDate } from "./calendar-date";

export type RoadmapPeriod = { startDate: string | null; dueDate: string | null };

export const validateRoadmapPeriod = ({ startDate, dueDate }: RoadmapPeriod) => {
  if (
    (startDate && parseCalendarDate(startDate) === null) ||
    (dueDate && parseCalendarDate(dueDate) === null)
  ) {
    return "正しい日付を入力してください";
  }
  return hasValidDateRange({ startDate, dueDate }) ? null : "完了予定日は開始日以降にしてください";
};

export const roadmapPeriodLabel = ({ startDate, dueDate }: Partial<RoadmapPeriod>) => {
  if (startDate && dueDate)
    return `${startDate} 〜 ${dueDate}（${inclusiveDays(startDate, dueDate)}日間）`;
  if (dueDate) return `完了予定日：${dueDate}`;
  if (startDate) return `開始日：${startDate}`;
  return "期間は未設定";
};

export type NameResult = { ok: true; name: string } | { ok: false; message: string };

// 名称は前後の空白を除いて保存する。空白のみ・長すぎる入力は保存せず理由を返す。
export const validateRoadmapName = (input: string): NameResult => {
  const name = input.trim();
  if (name === "") return { ok: false, message: "名称を入力してください" };
  if (input.length > createRoadmapBodyNameMax) {
    return { ok: false, message: `名称は${createRoadmapBodyNameMax}文字以内で入力してください` };
  }
  return { ok: true, name };
};

export type DescriptionResult =
  | { ok: true; description: string | null }
  | { ok: false; message: string };

// 説明は改行を保って保存する。空白だけなら未設定にする。
export const validateRoadmapDescription = (input: string): DescriptionResult => {
  if (input.trim() === "") return { ok: true, description: null };
  if (input.length > createRoadmapBodyDescriptionMax) {
    return {
      ok: false,
      message: `説明は${createRoadmapBodyDescriptionMax}文字以内で入力してください（現在${input.length}文字）`,
    };
  }
  return { ok: true, description: input };
};

// 複製先の名称の初期値。上限を超える分は元の名称を短くする（絵文字などの途中では切らない）。
export const duplicateRoadmapName = (name: string) => {
  const suffix = "のコピー";
  const chars = Array.from(new Intl.Segmenter("ja").segment(name), ({ segment }) => segment);
  while (chars.join("").length + suffix.length > createRoadmapBodyNameMax) chars.pop();
  return chars.join("").trimEnd() + suffix;
};
