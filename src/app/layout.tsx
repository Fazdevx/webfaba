import type { Metadata, Viewport } from "next";
import "../styles.css";

export const viewport: Viewport = {
  themeColor: "#ffffff",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export const metadata: Metadata = {
  title: "Fabamarket — POS e inventario",
  description: "Punto de venta e inventario para minimarket",
  manifest: "/manifest.webmanifest",
  appleWebApp: {
    capable: true,
    title: "Fabamarket",
    statusBarStyle: "black-translucent",
  },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="es">
      <body>{children}</body>
    </html>
  );
}
