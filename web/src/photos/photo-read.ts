// SPDX-License-Identifier: MIT
// A photo's bytes, as an address that an <img> takes. Studio's token goes in a
// header, which an <img> cannot send, and the page's policy allows `data:` and
// no `blob:`. A photo never changes: its name is made of what is in it.
import { useEffect, useState } from "react";
import { bytesOf } from "../api";

const read = new Map<string, Promise<string>>();
/** So many are held; the longest unused goes first. */
const mostHeld = 40;

export const photoPath = (question: string, file: string) =>
  `questions/photo?${new URLSearchParams({ question, photo: file }).toString()}`;

export function photoUrl(question: string, file: string): Promise<string> {
  const path = photoPath(question, file);
  const known = read.get(path) ?? bytesOf(path).then(asData);
  read.delete(path);
  read.set(path, known);
  known.catch(() => read.delete(path));
  for (const old of read.keys()) {
    if (read.size <= mostHeld) break;
    read.delete(old);
  }
  return known;
}
const asData = (bytes: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(Error("The photo could not be read."));
    reader.readAsDataURL(bytes);
  });

export function usePhoto(question: string, file: string) {
  const [shown, setShown] = useState<{
    of: string;
    url: string;
    error: string;
  }>({ of: "", url: "", error: "" });
  const of = `${question} ${file}`;
  useEffect(() => {
    let live = true;
    const show = (url: string, error = "") =>
      live && setShown({ of, url, error });
    photoUrl(question, file).then(
      (url) => show(url),
      (error: unknown) =>
        show("", error instanceof Error ? error.message : String(error)),
    );
    return () => {
      live = false;
    };
  }, [of, question, file]);
  return shown.of === of ? shown : { url: "", error: "" };
}
