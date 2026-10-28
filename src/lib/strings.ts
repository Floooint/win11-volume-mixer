import strings from "@/strings.json";

/**
 * 界面文案。所有文字都在 src/strings.json 中，改文案只需改那一个文件（后端的托盘菜单、
 * 错误提示等也从同一个文件读取，见 src-tauri/src/strings.rs）。
 * 同一句话只有一个变量，多处使用时引用同一个。
 */
export const t = strings;

/** 填入文案中的 `{name}` 这类占位符，如 `fmt(t.common.soundCount, { count: 2 })`。 */
export function fmt(text: string, values: Record<string, string | number>): string {
  return text.replace(/\{(\w+)\}/g, (placeholder, key: string) =>
    key in values ? String(values[key]) : placeholder,
  );
}
