import { MotionGlobalConfig } from "motion/react";

// Em testes (happy-dom/node), desliga o agendamento assíncrono de animações do motion/react para evitar
// AbortError do WAAPI do happy-dom ao desmontar e permitir asserções determinísticas em AnimatePresence.
MotionGlobalConfig.skipAnimations = true;
