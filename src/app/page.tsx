"use client";

import dynamic from "next/dynamic";

// La app es una SPA de escritorio migrada: se monta solo en el cliente
// (usa window/localStorage) sin SSR.
const App = dynamic(() => import("../App"), { ssr: false });

export default function Page() {
  return <App />;
}
