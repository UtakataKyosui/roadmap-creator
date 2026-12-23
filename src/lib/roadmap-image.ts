import {
  imageScale,
  isSmallScale,
  layoutRoadmapImage,
  roadmapImageFileName,
  type ImageColor,
  type ImageFont,
  type RoadmapImageInput,
} from "@roadmapper/domain/roadmap-image";

// ボタンを押したときだけ読み込む（RoadmapImageExport から動的に import する）。
export const downloadRoadmapImage = async (input: RoadmapImageInput) => {
  await document.fonts.ready;
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Canvas 2D is not available");

  const root = getComputedStyle(document.documentElement);
  const family = getComputedStyle(document.body).fontFamily;
  const setFont = ({ size, weight }: ImageFont) => {
    context.font = `${weight} ${size}px ${family}`;
  };
  const color = (value: ImageColor | `#${string}`) => {
    if (value.startsWith("#")) return value;
    const token = root.getPropertyValue(`--${value}`).trim();
    // canvasは不正な色を黙って無視するため、トークンがなければ失敗として扱う。
    if (!token) throw new Error(`Missing color token: --${value}`);
    return token;
  };

  try {
    const { width, height, shapes } = layoutRoadmapImage(input, (text, font) => {
      setFont(font);
      return context.measureText(text).width;
    });
    const scale = imageScale(width, height);
    // canvasの大きさを変えると描画状態が初期化されるため、設定はこの後で行う。
    canvas.width = Math.floor(width * scale);
    canvas.height = Math.floor(height * scale);
    context.scale(canvas.width / width, canvas.height / height);
    context.textBaseline = "middle";
    context.fillStyle = color("bg-app");
    context.fillRect(0, 0, width, height);
    for (const shape of shapes) {
      if (shape.kind === "text") {
        setFont(shape.font);
        context.fillStyle = color(shape.color);
        context.fillText(shape.text, shape.x, shape.y);
        continue;
      }
      context.beginPath();
      context.roundRect(shape.x, shape.y, shape.width, shape.height, shape.radius);
      if (shape.fill) {
        context.fillStyle = color(shape.fill);
        context.fill();
      }
      if (shape.stroke) {
        context.strokeStyle = color(shape.stroke);
        context.stroke();
      }
    }

    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!blob) throw new Error("Failed to encode PNG");
    const fileName = roadmapImageFileName(input.roadmap.name);
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName;
    link.click();
    // Safariは保存を始める前にURLが無効になると失敗するため、少し待ってから解放する。
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    return { fileName, small: isSmallScale(scale) };
  } finally {
    // iOS Safariはcanvasの合計メモリに上限があるため、すぐに手放す。
    canvas.width = 0;
    canvas.height = 0;
  }
};
