import { RouterProvider } from "react-router";
import "./lib/full-text";
import { router } from "./router";

export default function App() {
  return <RouterProvider router={router} />;
}
