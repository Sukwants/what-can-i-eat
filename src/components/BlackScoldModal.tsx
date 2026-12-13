"use client";

import { useEffect, useRef } from "react";

interface BlackScoldModalProps {
  open: boolean;
  onClose: () => void;
}

/**
 * 超过 15 cps 本地频率触发的黑屏惩罚：1s 内不可退出，1s 后自动关闭。
 */
export function BlackScoldModal({ open, onClose }: BlackScoldModalProps) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => {
      onCloseRef.current();
    }, 1000);
    return () => clearTimeout(timer);
  }, [open]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="点这么快？你几把有啥意见！"
      className="fixed inset-0 z-[110] flex flex-col items-center justify-center p-6 select-none"
      style={{ backgroundColor: "#000000" }}
    >
      <div className="max-w-xl text-center space-y-5">
        <p
          className="text-3xl sm:text-5xl font-black tracking-wider leading-tight"
          style={{ color: "#ffffff" }}
        >
          点这么快？你几把有啥意见！
        </p>
        <p className="text-xs tracking-widest" style={{ color: "#888888" }}>
          已触发 15 cps 限流 · 1s 后自动返回
        </p>
      </div>
    </div>
  );
}
