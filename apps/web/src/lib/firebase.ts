import { initializeApp } from "firebase/app";
import { getAuth, GoogleAuthProvider } from "firebase/auth";

// Public web configs — each identifies a Firebase project, not a secret. Access is enforced by the API's team list.
const STAGING = {
  apiKey: "AIzaSyCNuOTAHSCjh06-YyKXpU6pwDjagP3rXkw",
  authDomain: "theoysterstudios-crm-staging.firebaseapp.com",
  projectId: "theoysterstudios-crm-staging",
  appId: "1:263893568719:web:731daa9baeba397ac27bba",
  messagingSenderId: "263893568719",
};
const PRODUCTION = {
  apiKey: "AIzaSyDbDmP_YlR_jaLS2ouIXHU32En9VWY9SF4",
  authDomain: "theoysterstudios-crm.firebaseapp.com",
  projectId: "theoysterstudios-crm",
  appId: "1:654703145708:web:44fbe21506f7c96613abc9",
  messagingSenderId: "654703145708",
};

// vite.config.ts takes this from the project being deployed, so a site can't be built against the other one's sign-in.
const app = initializeApp(import.meta.env.VITE_FIREBASE_PROJECT === PRODUCTION.projectId ? PRODUCTION : STAGING);

export const auth = getAuth(app);
export const google = new GoogleAuthProvider();
google.setCustomParameters({ prompt: "select_account" });
