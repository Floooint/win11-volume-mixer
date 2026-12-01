import { useEffect, useState } from "react";
import { commands, events, type UpdateStatus } from "@/bindings";

/**
 * 新版本检测的状态（当前版本、上次检测到的最新版本和检测时间），读取前为 `null`。
 * 后端检测完成、设置变化时推送 `settings://changed`，这里随之重新读取。
 */
export function useUpdateStatus(): UpdateStatus | null {
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  useEffect(() => {
    const refresh = () => void commands.getUpdateStatus().then(setStatus);
    refresh();
    const unlisten = events.settingsChanged.listen(refresh);
    return () => void unlisten.then((fn) => fn());
  }, []);
  return status;
}
