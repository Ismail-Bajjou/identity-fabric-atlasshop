# La configuration Keycloak

Ce dossier contient l'export des trois realms du projet (Keycloak 26.8.4). Les secrets sont remplacés par `**********` et les utilisateurs ne sont pas inclus.

| Fichier | Public | Contenu principal |
|---|---|---|
| [corp-realm.json](corp-realm.json) | Employés | Annuaire LDAP, MFA obligatoire, deux connexions avec le partenaire |
| [customers-realm.json](customers-realm.json) | Clients | Inscription, vérification de l'adresse, consentement, GitHub |
| [partner-realm.json](partner-realm.json) | TransExpress | Fournisseur d'identité du partenaire, en OIDC et en SAML |

Ces fichiers sont longs, car ils contiennent aussi les réglages par défaut de Keycloak. Voici les parties propres au projet. Les extraits sont raccourcis.

## 1. Le second facteur est obligatoire (`corp`)

Le flux `browser-mfa` remplace le flux standard. Les conditions qui permettent d'éviter le code sont désactivées, et le code OTP est exigé.

| Étape | Exigence |
|---|---|
| `auth-username-password-form` | REQUIRED |
| `browser-mfa Browser - Conditional 2FA` | REQUIRED |
| `conditional-user-configured` | DISABLED |
| `conditional-credential` | DISABLED |
| `auth-otp-form` | **REQUIRED** |

## 2. L'annuaire est lu, jamais modifié (`corp`)

```json
"connectionUrl": ["ldap://openldap:389"],
"usersDn": ["ou=people,dc=atlasshop,dc=test"],
"editMode": ["READ_ONLY"],
"cachePolicy": ["NO_CACHE"],
"bindCredential": ["**********"]
```

`READ_ONLY` laisse midPoint seul responsable des employés. `NO_CACHE` rend un retrait de droit visible immédiatement.

## 3. Un groupe de l'annuaire devient un rôle (`corp`)

Le mapper `atlasshop-roles` relie la gouvernance (midPoint) à la connexion (Keycloak).

```json
"name": "atlasshop-roles",
"providerId": "role-ldap-mapper",
"config": {
  "roles.dn": ["ou=groups,dc=atlasshop,dc=test"],
  "role.object.classes": ["groupOfUniqueNames"],
  "membership.ldap.attribute": ["uniqueMember"],
  "mode": ["READ_ONLY"]
}
```

## 4. Le partenaire ne choisit pas ses droits (`corp`)

Les deux connexions avec TransExpress, OIDC et SAML, reçoivent un rôle fixe, défini par AtlasShop. `FORCE` applique la règle à chaque connexion.

```json
"identityProviderAlias": "transexpress",
"identityProviderMapper": "oidc-hardcoded-role-idp-mapper",
"config": { "syncMode": "FORCE", "role": "delivery-partner" }
```

| | OIDC | SAML |
|---|---|---|
| Alias | `transexpress` | `transexpress-saml` |
| Confiance | Secret partagé | Certificat du partenaire |
| Signature vérifiée | `validateSignature: true` | `validateSignature: true` |
| Demandes signées | Non | `wantAuthnRequestsSigned: true` |

## 5. Des adresses de retour exactes

Aucune adresse ne contient de caractère générique. Une connexion ne peut donc pas être renvoyée vers un autre site.

| Realm | Application | Adresse de retour |
|---|---|---|
| `corp` | `employee-portal` | `http://localhost:3000/callback` |
| `customers` | `shop` | `http://localhost:3001/callback` |
| `partner` | `atlasshop` | `http://localhost:8080/realms/corp/broker/transexpress/endpoint` |

Le mode *Direct access grants* est désactivé : aucune application ne manipule un mot de passe.

## 6. Blocage des essais de mots de passe (`corp` et `customers`)

```json
"bruteForceProtected": true,
"failureFactor": 5,
"waitIncrementSeconds": 60,
"maxFailureWaitSeconds": 900
```

Cinq échecs bloquent le compte pendant une minute, puis plus longtemps, avec un maximum de quinze minutes.

## 7. Un journal adapté au public

| Réglage | `corp` | `customers` |
|---|---|---|
| `eventsEnabled` | true | true |
| `eventsExpiration` | 90 jours | 90 jours |
| `adminEventsDetailsEnabled` | true | **false** |

Pour les clients, le détail des modifications n'est pas conservé, afin de limiter les données personnelles dans les journaux.

## 8. Le parcours client (`customers`)

```json
"registrationAllowed": true,
"registrationEmailAsUsername": true,
"verifyEmail": true
```

Le consentement publicitaire est un attribut facultatif du profil. Il n'est pas marqué comme requis et la case est décochée au départ.

```json
"name": "marketingConsent",
"displayName": "Receive AtlasShop offers by email",
"validations": { "options": { "options": ["Yes"] } },
"annotations": { "inputType": "multiselect-checkboxes" }
```

## Importer les realms

1. Dans Keycloak, ouvrir **Manage realms**, puis **Create realm**.
2. Choisir un des trois fichiers JSON et créer le realm. Recommencer pour les deux autres.
3. Remplacer les secrets masqués, qui ne sont pas utilisables tels quels :
   - régénérer le secret des clients `employee-portal` et `shop`, puis les copier dans `.env` ;
   - régénérer le secret du client `atlasshop` du realm `partner`, puis le copier dans le fournisseur `transexpress` du realm `corp` ;
   - saisir le mot de passe LDAP dans le fournisseur `ldap` ;
   - saisir l'identifiant et le secret de sa propre application GitHub.
4. Refaire l'échange des métadonnées SAML entre `corp` et `partner`, car chaque installation crée de nouvelles clés.
5. Créer les utilisateurs du partenaire dans le realm `partner`.
