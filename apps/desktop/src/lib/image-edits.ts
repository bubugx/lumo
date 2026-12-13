export type ImagePoint = { x: number; y: number };
export type ImageSize = { width: number; height: number };
export type ImageCrop = ImagePoint & ImageSize;
export type ImageAnnotation =
  | { kind: "stroke"; points: ImagePoint[]; thickness: number; color: string }
  | { kind: "rectangle" | "ellipse"; area: ImageCrop; thickness: number; color: string }
  | { kind: "text"; point: ImagePoint; text: string; size: number; color: string };
export type ImageEdit =
  | { kind: "annotations"; items: ImageAnnotation[] }
  | { kind: "erase"; points: ImagePoint[]; thickness: number }
  | { kind: "background"; point: ImagePoint; tolerance: number }
  | { kind: "comment"; point: ImagePoint; number: number; text: string }
  | { kind: "comment-update"; number: number; text: string | null }
  | { kind: "crop"; area: ImageCrop }
  | { kind: "resize"; size: ImageSize };

export const maxImageSide = 8192;
export const maxImagePixels = 16_777_216;

export function cropBetween(start: ImagePoint, end: ImagePoint): ImageCrop {
  return {
    x: Math.min(start.x, end.x),
    y: Math.min(start.y, end.y),
    width: Math.abs(start.x - end.x),
    height: Math.abs(start.y - end.y),
  };
}

function cropPixels({ width, height }: ImageSize, area: ImageCrop): ImageCrop {
  const x = Math.min(width - 1, Math.round(area.x * width));
  const y = Math.min(height - 1, Math.round(area.y * height));
  return {
    x,
    y,
    width: Math.max(1, Math.round((area.x + area.width) * width) - x),
    height: Math.max(1, Math.round((area.y + area.height) * height) - y),
  };
}

export function imageEditSize(size: ImageSize, edits: ImageEdit[]): ImageSize {
  for (const edit of edits) {
    if (edit.kind === "resize") size = edit.size;
    if (edit.kind === "crop") {
      const { width, height } = cropPixels(size, edit.area);
      size = { width, height };
    }
  }
  return size;
}

export function imageComments(edits: ImageEdit[]) {
  let comments: Extract<ImageEdit, { kind: "comment" }>[] = [];
  for (const edit of edits) {
    if (edit.kind === "comment") comments.push(edit);
    if (edit.kind === "comment-update")
      comments = comments.flatMap((comment) =>
        comment.number !== edit.number
          ? [comment]
          : edit.text === null
            ? []
            : [{ ...comment, text: edit.text }],
      );
    if (edit.kind !== "crop") continue;
    const { x, y, width, height } = edit.area;
    comments = comments.flatMap((comment) => {
      const point = { x: (comment.point.x - x) / width, y: (comment.point.y - y) / height };
      return point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1
        ? [{ ...comment, point }]
        : [];
    });
  }
  return comments;
}

export function paintImageStroke(
  context: CanvasRenderingContext2D,
  points: ImagePoint[],
  thickness: number,
  color: string | null,
) {
  if (!points.length) return;
  const { width, height } = context.canvas;
  const first = points[0];
  context.save();
  context.globalCompositeOperation = color ? "source-over" : "destination-out";
  context.strokeStyle = context.fillStyle = color ?? "#000";
  context.lineWidth = Math.max(1, thickness * Math.min(width, height));
  context.lineCap = context.lineJoin = "round";
  context.beginPath();
  if (points.length === 1) {
    context.arc(first.x * width, first.y * height, context.lineWidth / 2, 0, 2 * Math.PI);
    context.fill();
  } else {
    context.moveTo(first.x * width, first.y * height);
    for (const point of points.slice(1)) context.lineTo(point.x * width, point.y * height);
    context.stroke();
  }
  context.restore();
}

function annotationFont(
  item: Extract<ImageAnnotation, { kind: "text" }>,
  { width, height }: ImageSize,
) {
  const pixels = Math.max(1, item.size * Math.min(width, height));
  return { pixels, font: `600 ${pixels}px system-ui, sans-serif` };
}

export function annotationBounds(
  context: CanvasRenderingContext2D,
  item: ImageAnnotation,
): ImageCrop {
  if (item.kind === "text") {
    const { width, height } = context.canvas;
    const { font, pixels } = annotationFont(item, context.canvas);
    context.save();
    context.font = font;
    const textWidth = context.measureText(item.text).width;
    context.restore();
    return { ...item.point, width: textWidth / width, height: (pixels * 1.2) / height };
  }
  if (item.kind !== "stroke") return item.area;
  const first = item.points[0];
  let left = first.x,
    right = first.x,
    top = first.y,
    bottom = first.y;
  for (const { x, y } of item.points) {
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
}

export function paintImageAnnotation(context: CanvasRenderingContext2D, item: ImageAnnotation) {
  if (item.kind === "stroke") {
    paintImageStroke(context, item.points, item.thickness, item.color);
    return;
  }
  const { width, height } = context.canvas;
  context.save();
  if (item.kind === "text") {
    context.fillStyle = item.color;
    context.font = annotationFont(item, context.canvas).font;
    context.textBaseline = "top";
    context.fillText(item.text, item.point.x * width, item.point.y * height);
  } else {
    const { x, y, width: w, height: h } = item.area;
    context.lineWidth = Math.max(1, item.thickness * Math.min(width, height));
    context.strokeStyle = item.color;
    context.beginPath();
    if (item.kind === "rectangle") context.rect(x * width, y * height, w * width, h * height);
    else
      context.ellipse(
        (x + w / 2) * width,
        (y + h / 2) * height,
        (w * width) / 2,
        (h * height) / 2,
        0,
        0,
        2 * Math.PI,
      );
    context.stroke();
  }
  context.restore();
}

export function removeConnectedColor(image: ImageData, point: ImagePoint, tolerance: number) {
  const { data, width, height } = image;
  const start =
    Math.min(width - 1, Math.floor(point.x * width)) +
    Math.min(height - 1, Math.floor(point.y * height)) * width;
  const [red, green, blue] = data.subarray(start * 4, start * 4 + 3);
  const queue = new Uint32Array(width * height);
  let end = 0;
  const enqueue = (pixel: number) => {
    const offset = pixel * 4;
    if (
      !data[offset + 3] ||
      Math.max(
        Math.abs(data[offset] - red),
        Math.abs(data[offset + 1] - green),
        Math.abs(data[offset + 2] - blue),
      ) > tolerance
    )
      return;
    data[offset + 3] = 0;
    queue[end++] = pixel;
  };
  enqueue(start);
  for (let index = 0; index < end; index++) {
    const pixel = queue[index];
    if (pixel % width !== 0) enqueue(pixel - 1);
    if (pixel % width !== width - 1) enqueue(pixel + 1);
    if (pixel >= width) enqueue(pixel - width);
    if (pixel < width * (height - 1)) enqueue(pixel + width);
  }
}

function paintComment(
  context: CanvasRenderingContext2D,
  edit: Extract<ImageEdit, { kind: "comment" }>,
) {
  const { width, height } = context.canvas;
  const radius = Math.min(width / 2, height / 2, Math.max(1, Math.min(width, height) * 0.025));
  const x = Math.max(radius, Math.min(width - radius, edit.point.x * width));
  const y = Math.max(radius, Math.min(height - radius, edit.point.y * height));
  context.save();
  context.fillStyle = "#2461c9";
  context.beginPath();
  context.arc(x, y, radius, 0, Math.PI * 2);
  context.fill();
  context.fillStyle = "white";
  context.font = `600 ${radius * 1.2}px system-ui, sans-serif`;
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.fillText(String(edit.number), x, y, radius * 1.65);
  context.restore();
}

function resizeCanvas(
  canvas: HTMLCanvasElement,
  { width, height }: ImageSize,
  maxSide: number,
  maxPixels: number,
) {
  const scale = Math.min(
    1,
    maxSide / Math.max(width, height),
    Math.sqrt(maxPixels / (width * height)),
  );
  canvas.width = Math.max(1, Math.floor(width * scale));
  canvas.height = Math.max(1, Math.floor(height * scale));
  const context = canvas.getContext("2d");
  if (!context) throw Error("无法创建图片画布");
  context.imageSmoothingQuality = "high";
  return context;
}

export function renderImageEdits(
  image: HTMLImageElement,
  edits: ImageEdit[],
  canvas: HTMLCanvasElement,
  preview = false,
) {
  const maxSide = preview ? 1400 : maxImageSide;
  const maxPixels = preview ? 1400 ** 2 : maxImagePixels;
  let size = { width: image.naturalWidth, height: image.naturalHeight };
  let context = resizeCanvas(canvas, size, maxSide, maxPixels);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);

  const buffer = document.createElement("canvas");
  for (const [index, edit] of edits.entries()) {
    switch (edit.kind) {
      case "annotations":
        // Consecutive saves revise the same editable annotation layer.
        if (edits[index + 1]?.kind !== "annotations") {
          for (const item of edit.items) paintImageAnnotation(context, item);
        }
        break;
      case "erase":
        paintImageStroke(context, edit.points, edit.thickness, null);
        break;
      case "comment":
      case "comment-update":
        break;
      case "background": {
        const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
        removeConnectedColor(pixels, edit.point, edit.tolerance);
        context.putImageData(pixels, 0, 0);
        break;
      }
      case "crop":
      case "resize": {
        const area =
          edit.kind === "crop"
            ? cropPixels(canvas, edit.area)
            : { x: 0, y: 0, width: canvas.width, height: canvas.height };
        size = imageEditSize(size, [edit]);
        const copy = resizeCanvas(buffer, size, maxSide, maxPixels);
        copy.drawImage(
          canvas,
          area.x,
          area.y,
          area.width,
          area.height,
          0,
          0,
          buffer.width,
          buffer.height,
        );
        context = resizeCanvas(canvas, size, maxSide, maxPixels);
        context.drawImage(buffer, 0, 0);
        buffer.width = buffer.height = 0;
        break;
      }
    }
  }
  // The viewer uses interactive pins; exported images retain the numbered marks.
  if (!preview) for (const comment of imageComments(edits)) paintComment(context, comment);
}

export async function imageEditsPng(image: HTMLImageElement, edits: ImageEdit[]) {
  const canvas = document.createElement("canvas");
  try {
    renderImageEdits(image, edits, canvas);
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(Error("无法生成 PNG 图片"));
      }, "image/png"),
    );
  } finally {
    canvas.width = canvas.height = 0;
  }
}
