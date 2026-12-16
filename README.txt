EMPLOI DU TEMPS UA — VERSION AVEC SUIVI DES PRÉSENCES

FICHIERS
- index.html, style.css, app.js, manifest.json, sw.js : application à publier sur GitHub Pages.
- worker.js : code du Worker Cloudflare qui récupère le calendrier iCalendar.

1. CONFIGURATION DU WORKER CLOUDFLARE
1) Crée ou ouvre ton Worker Cloudflare.
2) Copie le contenu de worker.js dans le code du Worker, puis déploie-le.
3) Dans Variables d'exécution et secrets, ajoute un secret :
   Nom : ICS_URL
   Valeur : ton lien ICS personnel de l'Université d'Angers.
4) Vérifie que https://ADRESSE-DU-WORKER/health affiche OK.
5) Vérifie que https://ADRESSE-DU-WORKER/calendar affiche un JSON avec les propriétés "ics" et "updatedAt".

IMPORTANT : ne publie jamais ton lien ICS personnel dans GitHub et ne le colle pas dans l'application. Il doit rester dans le secret ICS_URL de Cloudflare. Attention : dans cette version, la route /calendar du Worker n'a pas d'authentification ; toute personne qui connaît l'adresse du Worker peut consulter le calendrier renvoyé. Ne partage donc pas cette adresse.

2. PUBLICATION DE L'APPLICATION
1) Dans ton dépôt GitHub existant, remplace index.html, style.css et app.js.
2) Remplace manifest.json et sw.js.
3) Ajoute worker.js au dépôt si tu veux garder son code avec le projet (le secret ICS_URL ne doit jamais être ajouté au dépôt).
4) Garde GitHub Pages activé.
5) Ouvre l'application publiée sur ton téléphone.
6) Appuie sur ⚙ et colle l'adresse principale du Worker Cloudflare, sans /calendar.
7) Enregistre puis appuie sur Actualiser.

3. FILTRAGE ET INFORMATIONS DES COURS
- Les séances portant le groupe MAN SVTC A ou MAN SVTC B sont masquées.
- Les séances MPC restent affichées et sont identifiées par une étiquette.
- Les séances MPC dont le texte contient Contrôle, DS, devoir surveillé, interrogation, évaluation ou partiel sont affichées en rouge.
- L'application tente de récupérer depuis les propriétés du fichier ICS : date, horaire, catégorie, salle, matière, semestre, groupe, personnel/enseignant et remarques.
- Les informations qui n'existent pas dans le fichier ICS ne peuvent pas être inventées ; elles restent simplement absentes dans la fiche du cours.

4. VALIDATION QUOTIDIENNE
- Sur la journée actuelle uniquement, le bloc « Fin des cours » apparaît sous les séances.
- Tu coches chaque séance suivie, puis tu valides.
- Les séances non cochées sont enregistrées comme absences.
- Les séances passées non validées deviennent des absences automatiques lors de la prochaine ouverture/activation de l'application.
- Tu peux corriger le statut de chaque ancienne séance dans l'onglet Historique.

LIMITE IMPORTANTE SUR MINUIT : une application web installée sur téléphone ne peut pas exécuter de code de façon garantie quand le navigateur/l'application est complètement fermé ou suspendu. Si elle reste active, le changement de date est traité à son retour au premier plan ; si elle était fermée, les absences sont enregistrées à la prochaine ouverture. Pour une exécution réelle à minuit même application fermée, il faudrait ajouter un stockage côté serveur et un déclencheur planifié Cloudflare, ce qui n'est pas inclus dans cette version.

5. STATISTIQUES ET DOSSIERS
- Le suivi commence au premier jour où tu ouvres la validation « Cours finis ».
- Les statistiques affichent le nombre de présences sous la forme « présentes / total des séances », ainsi que les absences et les heures.
- Les dossiers automatiques sont construits à partir des matières et des personnels identifiés.
- Tu peux créer des dossiers personnels filtrant les cours par matière, personnel, remarques, groupe, catégorie, salle, semestre ou texte présent dans les informations.
- Un cours peut apparaître dans plusieurs dossiers ; il n'est compté qu'une fois dans les statistiques générales.
- Les dossiers et le suivi sont stockés localement dans le navigateur de cet appareil. Ils ne sont pas synchronisés entre plusieurs appareils et peuvent être perdus si les données du navigateur sont effacées.

6. DONNÉES ET CONFIDENTIALITÉ
Le Worker transmet le texte ICS au navigateur de ton application. Le suivi des présences et les dossiers personnalisés restent dans le stockage local du navigateur. N'ajoute ni ton lien ICS ni un mot de passe aux fichiers publics.
