import type { ReactNode } from "react";
import { Companion } from "./Companion";

export function ConversationWelcomeLayout({
  title,
  description,
  className,
  interactiveMascot = true,
  children,
}: {
  title: string;
  description?: ReactNode;
  className?: string;
  interactiveMascot?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className={className ? `welcome ${className}` : "welcome"}>
      <div className="welcome-mascot" aria-hidden={!interactiveMascot}>
        <Companion interactive={interactiveMascot} />
      </div>
      <h1>{title}</h1>
      {description && <p className="welcome-description">{description}</p>}
      {children}
    </div>
  );
}
