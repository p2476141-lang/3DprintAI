# 3dprintAI (RUS)

### Your AI Technologist for 3D Printing

**3dprintAI** is an AI-powered Windows application designed to make 3D printing smarter, easier, and more accessible.

It combines an intelligent AI assistant, 3D model analysis, automated mesh repair, slicing, print preparation, and 3D printer management in one workspace.

The goal is simple: describe what you want to print in natural language, and let AI handle the technical workflow.

---

## ✨ Key Features

### 🤖 AI Technologist
- Natural-language interaction with an AI assistant.
- Intelligent task planning and tool orchestration.
- Automated execution of supported 3D printing workflows.
- Analysis of results and explanations in understandable language.
- Recommendations for print settings and troubleshooting.

### 🧩 3D Model Analysis
- Import STL and 3MF models.
- Analyze model geometry.
- Detect potential mesh defects.
- Repair supported mesh problems.
- Scale, rotate, move, and orient models.

### 🖨️ Slicing & G-code
- Integration with OrcaSlicer.
- Automated slicing through the OrcaSlicer CLI.
- Printer and material profile selection.
- G-code inspection and validation.
- Print time, filament usage, and layer information.

### 🔌 Printer Management
- Manage printer profiles and connected devices.
- Support for Bambu Lab printer profiles.
- Local network connection capabilities.
- Device status and telemetry integration.
- Filament and material information when supported by the printer.

### 🎨 Unified Workspace
- Modern Windows desktop interface.
- Interactive 3D model viewer.
- Project and print settings panels.
- AI assistant with progress and results.
- Access to technical details and advanced settings.

---

## 🧠 AI Technology

3dprintAI uses a local AI model through **Ollama**.

Current AI model:
- Qwen3.5 9B

The application is designed around an AI-driven workflow in which the assistant plans tasks, invokes available tools, evaluates their results, and explains the outcome.

---

## ⚙️ Requirements

- Windows 10/11 (64-bit)
- Ollama
- Qwen3.5 9B model
- OrcaSlicer for slicing functionality
- Compatible printer profiles and materials

Install Ollama and download the model:

```powershell
ollama pull qwen3.5:9b
```

---

## 🚀 Getting Started

1. Install Ollama.
2. Download the required AI model.
3. Install OrcaSlicer.
4. Launch 3dprintAI.
5. Import an STL or 3MF model.
6. Describe your task to the AI Technologist.
7. Review the analysis and print preparation results.

**Note:** 3dprintAI prepares and validates G-code. Physical printing must be started separately by the user through the printer software or supported printer interface.

---

## 🔒 Project Status

3dprintAI is under active development.

Features and integrations are being tested and improved. Printer connectivity, device detection, material recognition, and other hardware-dependent capabilities may vary depending on the printer model and configuration.

Contributions, bug reports, and feedback are welcome.

---

## 📜 License

This project is intended for non-commercial use under the **PolyForm Noncommercial License 1.0.0**.

Commercial use requires separate permission from the copyright holder.

See the [LICENSE](LICENSE) file for the complete terms.

---

## 🌐 Repository

[https://github.com/p2476141-lang/3DprintAI](https://github.com/p2476141-lang/3DprintAI)

---

**3dprintAI — From idea to print, with AI.**
