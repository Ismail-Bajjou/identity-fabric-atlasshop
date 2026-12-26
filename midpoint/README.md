# Les règles midPoint

Ce dossier contient toute la gouvernance (IGA) du projet, sous forme de fichiers XML à importer dans midPoint 4.10.

| Fichier | Rôle |
|---|---|
| [hr-resource.xml](hr-resource.xml) | Lecture du fichier RH |
| [ldap-resource.xml](ldap-resource.xml) | Création, modification et suppression des comptes OpenLDAP |
| [roles-and-rules.xml](roles-and-rules.xml) | Les 6 rôles, la règle « le poste donne le rôle » et le type d'employé |
| [separation-of-duties.xml](separation-of-duties.xml) | Séparation des tâches entre les deux rôles de la finance |
| [sales-approval.xml](sales-approval.xml) | Approbation obligatoire pour une demande manuelle du rôle `sales` |
| [access-review.xml](access-review.xml) | Campagne de revue des accès donnés à la main |
| [hr-sync-task.xml](hr-sync-task.xml) | Synchronisation automatique, chaque minute |

`roles-and-rules.xml` contient aussi la version finale de la ressource RH, reliée au type d'employé.

## 1. Reconnaître une personne

Le numéro d'employé relie la ligne du fichier RH au bon utilisateur, même si le nom change.

```xml
<correlator>
    <focusItem>personalNumber</focusItem>
</correlator>
```

## 2. Le statut décide de l'accès

Toute valeur autre que `active` archive la personne. En cas d'erreur de saisie, un accès est donc retiré plutôt que conservé.

```xml
<ref>ri:status</ref>
<inbound>
    <name>status-to-lifecycleState</name>
    <description>Anything other than "active" removes the person's access</description>
    <strength>strong</strength>
    <expression>
        <script>
            <code>input == 'active' ? 'active' : 'archived'</code>
        </script>
    </expression>
    <target><path>lifecycleState</path></target>
</inbound>
```

**Test :** `active` est remplacé par `left`. Le compte est supprimé de l'annuaire et la connexion est refusée.

## 3. Le poste donne le rôle

L'intitulé du poste est comparé à une table de correspondance.

```xml
<name>job-title-to-role</name>
<strength>strong</strength>
<source><path>title</path></source>
<expression>
    <assignmentTargetSearch>
        <targetType>RoleType</targetType>
        <filter>
            <q:equal>
                <q:path>identifier</q:path>
                <expression>
                    <script>
                        <code>
                            def roles = ['HR Officer': 'hr', 'Finance Clerk': 'finance-clerk', 'Finance Manager': 'finance-manager', 'Sales Representative': 'sales', 'IT Administrator': 'it-admin']
                            return roles[basic.stringify(title)] ?: 'no-role-for-this-job'
                        </code>
                    </script>
                </expression>
            </q:equal>
        </filter>
```

Les rôles donnés par cette règle portent la marque `hr-job`. midPoint sait ainsi lesquels retirer quand le poste change, sans toucher aux rôles accordés à la main.

```xml
<set>
    <condition>
        <script><code>input?.subtype?.contains('hr-job')</code></script>
    </condition>
</set>
```

**Test :** un employé passe de *Finance Clerk* à *Sales Representative*. Il reçoit `sales` et perd `finance-clerk`.

## 4. Un rôle ouvre un groupe de l'annuaire

Chaque rôle crée le compte OpenLDAP et l'ajoute au groupe du même nom. Exemple avec `employee` :

```xml
<inducement>
    <construction>
        <resourceRef oid="a71a5000-0000-4000-8000-000000000002" type="ResourceType"/>
        <kind>account</kind>
        <intent>default</intent>
        <association>
            <ref>ri:group</ref>
            <outbound>
                <strength>strong</strength>
                <expression>
                    <associationTargetSearch>
                        <filter>
                            <q:text>attributes/ri:cn = "employee"</q:text>
                        </filter>
                        <searchStrategy>onResourceIfNeeded</searchStrategy>
                    </associationTargetSearch>
                </expression>
            </outbound>
        </association>
    </construction>
</inducement>
```

Le nom du compte dans l'annuaire est construit automatiquement :

```xml
<name>name-to-dn</name>
<strength>strong</strength>
<source><path>name</path></source>
<expression>
    <script><code>basic.composeDnWithSuffix('uid', name, 'ou=people,dc=atlasshop,dc=test')</code></script>
</expression>
```

## 5. Séparation des tâches

`finance-clerk` crée les paiements et `finance-manager` les valide. Chacun des deux rôles exclut l'autre. L'action `enforcement` bloque l'opération, y compris pour un administrateur.

```xml
<policyRule>
    <name>separation-of-duties-payments</name>
    <policyConstraints>
        <exclusion>
            <targetRef oid="a71a5000-0000-4000-8000-000000000104" type="RoleType"/>
        </exclusion>
    </policyConstraints>
    <policyActions>
        <enforcement/>
    </policyActions>
</policyRule>
```

**Test :** l'ajout de `finance-clerk` à une personne déjà `finance-manager` est refusé avec le message *Violation of SoD policy*.

## 6. Approbation

Une demande manuelle du rôle `sales` est mise en attente jusqu'à la décision d'une responsable. S'il n'y a pas d'approbateur, la demande est rejetée. Les employés dont le poste justifie déjà ce rôle ne sont pas concernés.

```xml
<policyRule>
    <name>sales-access-needs-approval</name>
    <policyConstraints>
        <assignment>
            <operation>add</operation>
        </assignment>
    </policyConstraints>
    <policyActions>
        <approval>
            <approvalSchema>
                <stage>
                    <number>1</number>
                    <name>Sales team approval</name>
                    <approverRef type="UserType">
                        <filter>
                            <q:text>name = "i.chraibi"</q:text>
                        </filter>
                        <resolutionTime>run</resolutionTime>
                    </approverRef>
                    <outcomeIfNoApprovers>reject</outcomeIfNoApprovers>
                </stage>
            </approvalSchema>
        </approval>
    </policyActions>
</policyRule>
```

**Test :** le rôle demandé pour une employée des RH n'apparaît dans l'annuaire qu'après l'approbation.

## 7. Revue des accès

La campagne ne porte que sur les accès donnés à la main. Ceux qui viennent du poste sont exclus grâce à la marque `hr-job`.

```xml
<itemSelectionExpression>
    <script>
        <code>!assignment.subtype.contains('hr-job')</code>
    </script>
</itemSelectionExpression>
```

La remédiation est automatique : un accès révoqué est retiré à la clôture de la campagne.

**Test :** le rôle temporaire `sales` est révoqué, puis disparaît de l'annuaire.

## Ordre d'importation

`hr-resource`, `ldap-resource`, `roles-and-rules`, `separation-of-duties`, `sales-approval`, `access-review`, `hr-sync-task`, en cochant *Overwrite existing object*.

`ldap-resource.xml` ne contient pas de mot de passe. Il faut remplacer `PUT_LDAP_PASSWORD_HERE` dans une copie nommée `ldap-resource-local.xml`, ignorée par Git.
