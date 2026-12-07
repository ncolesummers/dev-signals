import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { connection } from "next/server";
import "./globals.css";
import { isDemoMode } from "@/lib/db/environment";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "DevSignals",
  description:
    "Engineering metrics dashboard for DORA and pull request flow, built on Azure DevOps data.",
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // Render per request, so the banner reflects the running server's
  // DEMO_MODE. A prerendered layout would keep whatever the build saw, and a
  // build without demo mode started with it would show synthetic data
  // unlabelled.
  await connection();

  return (
    <html lang="en">
      <body
        className={`${geistSans.variable} ${geistMono.variable} antialiased`}
      >
        {isDemoMode() && (
          <p className="border-b bg-muted px-4 py-2 text-center text-sm text-foreground">
            Demo mode. All organizations, projects and figures shown are
            synthetic.
          </p>
        )}
        {children}
      </body>
    </html>
  );
}
