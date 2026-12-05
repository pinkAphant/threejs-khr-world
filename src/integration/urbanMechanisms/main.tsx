import { createRoot } from "react-dom/client";
import { UrbanMechanismsScene } from "./UrbanMechanismsScene";
import "./styles.css";

const root = document.getElementById("root");
if (!root) throw new Error("Missing urban mechanisms root");
createRoot(root).render(<UrbanMechanismsScene />);
