import React, { useEffect, useRef, useState } from "react";
import {
  createHouseRecipe,
  downloadHouseRecipe,
  listHouseRecipes,
  parseHouseRecipe,
  type HouseRecipe,
} from "../core/houseRecipes";
import { WORLD_CAR_PRESETS, buildGarageWorldVehicle, loadCustomWorldKhrAsset, loadManifestWorldKhrAsset, UNIVERSAL_WORLD_ACCEPT } from "../core/worldAssetLoader";
import { useEditorStore } from "../ecs/world";

export function RecipePanel() {
  const tool = useEditorStore((s) => s.tool);
  const activeRecipe = useEditorStore((s) => s.activeHouseRecipe);
  const recipeRevision = useEditorStore((s) => s.recipeRevision);
  const statusMessage = useEditorStore((s) => s.statusMessage);
  const setActiveHouseRecipe = useEditorStore((s) => s.setActiveHouseRecipe);
  const storeHouseRecipe = useEditorStore((s) => s.storeHouseRecipe);
  const capturePlacedHouse = useEditorStore((s) => s.capturePlacedHouse);
  const registerImportedWorldAsset = useEditorStore((s) => s.registerImportedWorldAsset);
  const setStatusMessage = useEditorStore((s) => s.setStatusMessage);
  const [recipes, setRecipes] = useState<HouseRecipe[]>(() => listHouseRecipes());
  const [name, setName] = useState("My C12 House");
  const [carPreset, setCarPreset] = useState<string>("pickup");
  const [manifestUrl, setManifestUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const recipeFileRef = useRef<HTMLInputElement>(null);
  const assetFileRef = useRef<HTMLInputElement>(null);
  const sceneFileRef = useRef<HTMLInputElement>(null);

  useEffect(() => setRecipes(listHouseRecipes()), [recipeRevision]);
  useEffect(() => {
    if (!statusMessage) return;
    const timer = window.setTimeout(() => setStatusMessage(null), 4200);
    return () => window.clearTimeout(timer);
  }, [statusMessage, setStatusMessage]);

  const run = (action: () => void) => {
    try {
      action();
    } catch (error) {
      setStatusMessage(error instanceof Error ? error.message : String(error));
    }
  };

  return (
    <>
      <div className="fixed top-4 right-4 z-30 w-[300px] pointer-events-auto border border-cyan-200/20 bg-[#081119]/92 shadow-[0_18px_60px_rgba(0,0,0,.38)] backdrop-blur-md text-slate-200">
        <div className="px-3 py-2 border-b border-cyan-200/15 flex items-center justify-between">
          <div>
            <div className="text-[10px] tracking-[0.22em] text-cyan-300">C12 HOUSE RECIPES</div>
            <div className="text-[9px] text-slate-500 mt-0.5">EXACT LATTICE · JSON V1</div>
          </div>
          <div className="w-2 h-2 rotate-45 bg-amber-400 shadow-[0_0_12px_#f59e0b]" />
        </div>
        <div className="p-3 space-y-2 text-[11px] font-mono">
          <label className="block text-slate-500">
            ACTIVE RECIPE
            <select
              value={activeRecipe.id}
              onChange={(e) => {
                const recipe = recipes.find((item) => item.id === e.target.value);
                if (recipe) run(() => setActiveHouseRecipe(recipe));
              }}
              className="mt-1 w-full px-2 py-1.5 bg-[#101b24] text-cyan-100 border border-slate-700 outline-none focus:border-cyan-400"
            >
              {recipes.map((recipe) => <option key={recipe.id} value={recipe.id}>{recipe.name}</option>)}
            </select>
          </label>
          <div className="grid grid-cols-3 gap-1">
            <button type="button" onClick={() => useEditorStore.getState().setTool("house")} className={`py-1.5 border ${tool === "house" ? "border-cyan-400 text-cyan-200 bg-cyan-950/50" : "border-slate-700 text-slate-400 hover:text-white"}`}>PLACE</button>
            <button type="button" onClick={() => downloadHouseRecipe(activeRecipe)} className="py-1.5 border border-slate-700 text-slate-400 hover:text-white">EXPORT</button>
            <button type="button" onClick={() => recipeFileRef.current?.click()} className="py-1.5 border border-slate-700 text-slate-400 hover:text-white">IMPORT</button>
          </div>
          <div className="flex gap-1">
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} aria-label="New recipe name" className="min-w-0 flex-1 px-2 py-1.5 bg-[#101b24] border border-slate-700 outline-none focus:border-amber-400" />
            <button
              type="button"
              onClick={() => run(() => {
                const id = `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "house"}-${Date.now().toString(36)}`;
                const modules = activeRecipe.modules.map((module) => ({ ...module }));
                storeHouseRecipe(createHouseRecipe(id, name, modules));
              })}
              className="px-2 border border-amber-500/50 text-amber-300 hover:bg-amber-950/30"
            >SAVE AS</button>
          </div>
          <button type="button" onClick={() => run(() => {
            const id = `captured-${Date.now().toString(36)}`;
            capturePlacedHouse(name, id);
          })} className="w-full py-1.5 border border-slate-700 text-slate-400 hover:text-white text-left px-2">CAPTURE PLACED C12 MODULES</button>
          <div className="flex gap-1">
            <select aria-label="Garage vehicle" value={carPreset}
              onChange={e => setCarPreset(e.target.value)}
              className="min-w-0 flex-1 bg-[#101b24] text-cyan-100 border border-slate-700 px-2">
              {WORLD_CAR_PRESETS.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
            </select>
            <button type="button" disabled={busy} className="border border-cyan-500/50 px-2 py-1.5 text-cyan-200"
              onClick={async () => {
                setBusy(true);
                try { registerImportedWorldAsset(await buildGarageWorldVehicle(carPreset)); }
                catch (error) { setStatusMessage(error instanceof Error ? error.message : String(error)); }
                finally { setBusy(false); }
              }}>ADD VEHICLE</button>
          </div>
          <button type="button" disabled={busy} onClick={() => assetFileRef.current?.click()} className="w-full py-1.5 border border-slate-700 text-slate-500 hover:text-white text-left px-2 disabled:opacity-40">{busy ? "LOADING KHR ASSET…" : "IMPORT KHR VEHICLE / STRUCTURE"}</button>
          <div className="flex gap-1">
            <input
              aria-label="Asset manifest URL"
              value={manifestUrl}
              onChange={(event) => setManifestUrl(event.target.value)}
              placeholder="https://…/manifest.json"
              className="min-w-0 flex-1 px-2 py-1.5 bg-[#101b24] border border-slate-700 outline-none focus:border-cyan-400"
            />
            <button
              type="button"
              disabled={busy || !manifestUrl.trim()}
              className="border border-cyan-500/50 px-2 py-1.5 text-cyan-200 disabled:opacity-40"
              onClick={async () => {
                setBusy(true);
                try {
                  registerImportedWorldAsset(await loadManifestWorldKhrAsset(manifestUrl.trim()));
                } catch (error) {
                  setStatusMessage(error instanceof Error ? error.message : String(error));
                } finally {
                  setBusy(false);
                }
              }}
            >MANIFEST</button>
          </div>
          <div className="grid grid-cols-2 gap-1">
            <button type="button" onClick={() => {
              const json = window.KHR3?.exportScene();
              if (!json) return;
              const url = URL.createObjectURL(new Blob([json], { type: "application/json" }));
              const anchor = document.createElement("a");
              anchor.href = url;
              anchor.download = "world-scene.json";
              anchor.click();
              window.setTimeout(() => URL.revokeObjectURL(url), 1000);
            }} className="py-1.5 border border-slate-700 text-slate-400 hover:text-white">EXPORT SCENE</button>
            <button type="button" onClick={() => sceneFileRef.current?.click()} className="py-1.5 border border-slate-700 text-slate-400 hover:text-white">IMPORT SCENE</button>
          </div>
          <div className="pt-1 text-[9px] leading-relaxed text-slate-600">
            {activeRecipe.modules.length} modules · 3 m sockets · 30° yaw<br />window.KHR3.recipes · MCP-ready
          </div>
        </div>
        <input
          ref={recipeFileRef}
          type="file"
          accept=".json,application/json"
          className="hidden"
          onChange={async (e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (!file) return;
            try {
              const recipe = parseHouseRecipe(await file.text());
              storeHouseRecipe(recipe);
            } catch (error) {
              setStatusMessage(error instanceof Error ? error.message : String(error));
            }
          }}
        />
        <input
          ref={assetFileRef}
          type="file"
          accept={UNIVERSAL_WORLD_ACCEPT}
          className="hidden"
          onChange={async (e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (!file) return;
            setBusy(true);
            try {
              registerImportedWorldAsset(await loadCustomWorldKhrAsset(file));
            } catch (error) {
              setStatusMessage(error instanceof Error ? error.message : String(error));
            } finally {
              setBusy(false);
            }
          }}
        />
        <input
          ref={sceneFileRef}
          type="file"
          accept=".json,application/json"
          className="hidden"
          onChange={async (event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (!file) return;
            setBusy(true);
            try {
              await window.KHR3?.importScene(await file.text());
              setStatusMessage("Scene loaded with verified assets");
            } catch (error) {
              setStatusMessage(error instanceof Error ? error.message : String(error));
            } finally {
              setBusy(false);
            }
          }}
        />
      </div>
      {statusMessage && (
        <div role="status" className="fixed bottom-[104px] left-1/2 -translate-x-1/2 z-40 max-w-[80vw] px-3 py-2 border border-cyan-300/30 bg-[#071018]/95 text-cyan-100 text-[11px] font-mono shadow-xl">
          {statusMessage}
        </div>
      )}
    </>
  );
}
