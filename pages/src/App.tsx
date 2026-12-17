import { BrowserRouter, Route, Routes } from "react-router";
import { AuthProvider, UnlockScreen, useAuth } from "./auth.tsx";
import { Shell } from "./shell.tsx";
import { ThemeProvider } from "./theme.tsx";
import { Body } from "./views/Body.tsx";
import { Diet } from "./views/Diet.tsx";
import { Reports } from "./views/Reports.tsx";
import { Today } from "./views/Today.tsx";
import { Workouts } from "./views/Workouts.tsx";

export function App() {
  return (
    <ThemeProvider>
      <AuthProvider>
        <BrowserRouter>
          <Gate />
        </BrowserRouter>
      </AuthProvider>
    </ThemeProvider>
  );
}

function Gate() {
  const { ready } = useAuth();
  if (!ready) return <UnlockScreen />;
  return (
    <Routes>
      <Route element={<Shell />}>
        <Route index element={<Today />} />
        <Route path="workouts" element={<Workouts />} />
        <Route path="diet" element={<Diet />} />
        <Route path="body" element={<Body />} />
        <Route path="reports" element={<Reports />} />
        <Route path="*" element={<p className="text-sm text-muted">没有这个页面。</p>} />
      </Route>
    </Routes>
  );
}
