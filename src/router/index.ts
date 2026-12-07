import { createRouter, createWebHashHistory } from 'vue-router'
import HomeView from '../views/HomeView.vue'
import CharacterLibraryView from '../views/CharacterLibraryView.vue'
import CreateFromImageView from '../views/CreateFromImageView.vue'
import FaceCharacterView from '../views/FaceCharacterView.vue'
import CharacterEditView from '../views/CharacterEditView.vue'
import SettingsProvidersView from '../views/SettingsProvidersView.vue'
import SettingsProviderCreateView from '../views/SettingsProviderCreateView.vue'
import SettingsProviderView from '../views/SettingsProviderView.vue'
import SettingsGeneralView from '../views/SettingsGeneralView.vue'

const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', name: 'home', component: HomeView },
    { path: '/library', name: 'library', component: CharacterLibraryView },
    { path: '/create', name: 'create', component: CreateFromImageView },
    { path: '/create/image', redirect: (to) => ({ name: 'create', query: to.query }) },
    { path: '/character/:id', redirect: (to) => ({ name: 'face-character', params: to.params }) },
    { path: '/face/:id', name: 'face-character', component: FaceCharacterView },
    { path: '/character/:id/edit', name: 'character-edit', component: CharacterEditView },
    { path: '/settings/providers', name: 'providers', component: SettingsProvidersView },
    { path: '/settings/providers/new', name: 'provider-new', component: SettingsProviderCreateView },
    { path: '/settings/providers/:id', name: 'provider', component: SettingsProviderView },
    { path: '/settings/general', name: 'settings-general', component: SettingsGeneralView },
    { path: '/:pathMatch(.*)*', redirect: '/' },
  ],
})

export default router
