// The main DOM owns dialogs; native plugin views keep their pixels beneath it.
const preparations = new Set<() => Promise<void>>();

export function registerPluginOverlay(prepare: () => Promise<void>) {
  preparations.add(prepare);
  return () => {
    preparations.delete(prepare);
  };
}

/** Prepare before mounting the dialog so its first frame already has a backdrop. */
export async function preparePluginOverlay() {
  await Promise.allSettled([...preparations].map((prepare) => prepare()));
}
