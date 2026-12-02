/**
 * 是否少播放动效：设置“界面动效”为减弱或关闭（html 带 data-motion，见 src/App.tsx），
 * 或系统开启了“减少动画”。代码里播放的位移、缩放、回弹动画先查这里。
 */
export function reducedMotion(): boolean {
  return (
    document.documentElement.dataset.motion !== undefined ||
    matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}
