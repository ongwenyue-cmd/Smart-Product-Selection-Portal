import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Smart Product Selection Portal",
  description: "Conversational, evidence-backed product selection with RAG",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="zh">
      <body>{children}</body>
    </html>
  );
}
