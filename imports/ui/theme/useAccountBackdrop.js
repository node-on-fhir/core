// imports/ui/theme/useAccountBackdrop.js
//
// The optional backdrop for the account screens (sign in, sign up), set per
// deployment:
//
//   settings.public.accounts.backgroundImagePath      light mode (and dark, when no dark one is set)
//   settings.public.accounts.backgroundImagePathDark  dark mode
//
// Each is an image path ('/backgrounds/ambiance/Zen.jpg') or a 'color:#hex'
// value. Returns an sx fragment to spread onto the page's root box; it is
// empty when neither is set, so the page keeps the app's own background.

import { Meteor } from 'meteor/meteor';
import { get } from 'lodash';
import { useTheme } from '@mui/material/styles';
import { backgroundStyleFor, backgroundForMode } from './backgroundValue.js';

export function useAccountBackdrop() {
  const mode = useTheme().palette.mode === 'dark' ? 'dark' : 'light';
  return backgroundStyleFor(backgroundForMode(
    get(Meteor, 'settings.public.accounts.backgroundImagePath'),
    get(Meteor, 'settings.public.accounts.backgroundImagePathDark'),
    mode
  ));
}

export default useAccountBackdrop;
