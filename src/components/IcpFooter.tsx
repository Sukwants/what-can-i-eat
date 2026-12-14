"use client";

interface IcpFooterProps {
  beian?: string;
  className?: string;
}

export function IcpFooter({ beian, className = "" }: IcpFooterProps) {
  const text = beian?.trim();
  if (!text) return null;

  return (
    <footer
      className={`text-center text-[11px] leading-relaxed select-none ${className}`}
      style={{ color: "var(--md-outline)" }}
    >
      <a
        href="https://beian.miit.gov.cn/"
        target="_blank"
        rel="noopener noreferrer"
        className="hover:underline opacity-80 hover:opacity-100 transition-opacity"
      >
        {text}
      </a>
    </footer>
  );
}
