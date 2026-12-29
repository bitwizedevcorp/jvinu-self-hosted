import { notFound } from "next/navigation";
import Sample from "./sample";

/**
 * The file explorer with made-up connections and files, to check its layout without real
 * storage (#home and #empty show those states). It needs no sign-in, so it exists only in
 * development: a built server answers 404.
 */
export default function LocalLayoutCheckPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <Sample />;
}
