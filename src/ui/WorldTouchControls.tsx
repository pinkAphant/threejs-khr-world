import React, { useEffect, useState } from "react";
import { Joystick, VirtualButton } from "@pinkaphant/ecctrl/input";
import { useEditorStore } from "../ecs/world";

function detectTouch(): boolean {
  if (typeof window === "undefined") return false;
  try {
    const q = new URLSearchParams(window.location.search).get("touch");
    if (q === "1" || q === "true") return true;
    if (q === "0" || q === "false") return false;
  } catch {
    // ignore
  }
  if (typeof navigator !== "undefined" && navigator.maxTouchPoints > 0) return true;
  if (typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches) return true;
  return false;
}

const FONT = "ui-monospace, SFMono-Regular, Menlo, monospace";

function btnWrap(size: number, right: string, bottom: string, accent = false): React.CSSProperties {
  return {
    position: "fixed",
    right,
    bottom,
    width: `${size}px`,
    height: `${size}px`,
    zIndex: 40,
    background: accent ? "rgba(245, 158, 11, 0.24)" : "rgba(8, 17, 25, 0.72)",
    border: accent ? "1.5px solid rgba(245, 158, 11, 0.9)" : "1.5px solid rgba(148, 163, 184, 0.42)",
    borderRadius: "50%",
  };
}

function btnCap(size: number, accent = false): React.CSSProperties {
  const inner = Math.max(30, size - 10);
  return {
    width: `${inner}px`,
    height: `${inner}px`,
    background: accent ? "rgba(245, 158, 11, 0.92)" : "rgba(15, 23, 34, 0.9)",
    color: accent ? "#081119" : "#f1f5f9",
    fontFamily: FONT,
    fontSize: "10px",
    fontWeight: 700,
    borderRadius: "50%",
  };
}

export function WorldTouchControls(): React.JSX.Element | null {
  const tool = useEditorStore((s) => s.tool);
  const driveMode = useEditorStore((s) => s.driveMode);
  const [touch, setTouch] = useState(detectTouch);

  useEffect(() => {
    const onTouch = () => setTouch(true);
    window.addEventListener("touchstart", onTouch, { passive: true, once: true });
    return () => window.removeEventListener("touchstart", onTouch);
  }, []);

  if (!touch || tool !== "play") return null;

  const isFoot = driveMode === "foot";
  const isVtol = driveMode === "vtol";

  return (
    <>
      <Joystick
        id="left"
        joystickMaxRadius={50}
        joystickWrapperStyle={{
          position: "fixed",
          left: "max(10px, env(safe-area-inset-left))",
          bottom: "calc(max(10px, env(safe-area-inset-bottom)) + 56px)",
          width: "152px",
          height: "152px",
          zIndex: 40,
        }}
        joystickBaseStyle={{
          width: "108px",
          height: "108px",
          background: "rgba(8, 17, 25, 0.62)",
          border: "1.5px solid rgba(148, 163, 184, 0.45)",
        }}
        joystickKnobStyle={{
          width: "52px",
          height: "52px",
          background: "rgba(241, 245, 249, 0.9)",
          border: "2px solid #f59e0b",
        }}
      />
      <VirtualButton
        id="run"
        label={isFoot ? "RUN" : isVtol ? "UP" : "BOOST"}
        buttonWrapperStyle={btnWrap(64, "calc(max(14px, env(safe-area-inset-right)) + 4px)", "calc(max(14px, env(safe-area-inset-bottom)) + 64px)", true)}
        buttonCapStyle={btnCap(64, true)}
      />
      <VirtualButton
        id="jump"
        label={isFoot ? "JUMP" : isVtol ? "DN" : "BRK"}
        buttonWrapperStyle={btnWrap(58, "calc(max(14px, env(safe-area-inset-right)) + 78px)", "calc(max(14px, env(safe-area-inset-bottom)) + 70px)", false)}
        buttonCapStyle={btnCap(58, false)}
      />
      <VirtualButton
        id="interact"
        label="MODE"
        buttonWrapperStyle={btnWrap(52, "calc(max(14px, env(safe-area-inset-right)) + 8px)", "calc(max(14px, env(safe-area-inset-bottom)) + 138px)", false)}
        buttonCapStyle={btnCap(52, false)}
      />
    </>
  );
}
