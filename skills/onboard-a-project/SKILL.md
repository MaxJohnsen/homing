---
name: onboard-a-project
description: How to bring the working context of a project the user keeps in a folder into Homing, so any assistant starts from it, while code and tools stay in the folder. Use it when the user asks to onboard, move or connect a project or folder to Homing.
---

# Onboarding a project

Many projects live in a folder: an instructions file for the assistant, a status file, meeting notes, estimates, routines, and often code and tools. The folder works, but only in the tool that opens it, and only as current as the last time someone updated it by hand. You move what people look up into Homing, so every assistant, on every device, starts from it and keeps it current as it works. What tools run stays in the folder.

## What goes where

One home for each thing. Don't copy into Homing what stays in the folder, and don't leave in the folder what moved. A pointer is fine: the space says where its folder is, and the folder says which space it belongs to.

- **Stays in the folder:** code, scripts, build files and templates, files that are made (PDF, Word, slides), copies of other repositories, data files that code reads, credentials and configuration, and engineering documents that change with the code, such as AGENTS.md, specifications and architecture notes.
- **Goes to Homing:** what the project is and where it stands; the people; agreements, prices, decisions and their reasons; what meetings decided; estimates and how they turned out; open questions; lessons; how the user wants the work done.
- **Rules**, such as what must never happen, language and tone: proposed as rules in the project's space, all in one plan, for the user to approve. Only people change rules.
- **Routines**, such as slash commands or skills in the folder: one that runs the folder's scripts or writes its files stays there. One that is only judgment can become a skill in Homing, which the user adds in Homing themselves. Say which is which.
- **Places others work in**, such as a client's Notion or shared drive: they stay as they are. Keep in Homing what an assistant needs to work with them, such as where things are and how they are organised.

## Steps

1. **Get the map.** Call `context` for the project's space. If there is none, agree with the user where it goes and create it. If pages about the project already exist elsewhere, such as in a parent space, move them into the project's space. Read the folder's instructions file and its status first, then the rest, newest and most current first.
2. **Write the space** the way the skill learn-from-a-mailbox describes it: an overview, People, Open, a page for each subject someone would look up with how it stands first, and Course of things in a few items a year. Use the same page names as the user's other spaces for People, Open and Course of things, and write in the project's own language. Where the project already keeps its tasks, such as on a client's board, they stay there; Open holds what is open for the user. Cite the files: give the file's path in the folder as the source's reference, with its date, and the words a fact rests on as the excerpt. What is current gets full attention; old meeting notes become a few items of history.
3. **Propose the rules** in one plan (`act` with `plan.propose` and a `guidance.propose` step for each, at most 20; join rules about the same thing), on the user's private side unless they say the space's other members should follow them too.
4. **Say in the space's overview where the folder is**: its path, any repository, and what stays there.
5. **Suggest a new instructions file for the folder**, short: which space it belongs to, that a task needing the why, who or what was agreed starts with `context` for that space, where the code and scripts are, and what stays in the folder. Show it to the user; don't change the folder's files unless they say so.
6. **Tell the user** what moved, what stayed and why, and what is theirs to do: approve the rules, add the skills, take over the instructions file, and stop updating the files that moved.

## Afterwards

Work as before in the folder, and write to Homing as you work, not at the end of a session. A task that is only about code needs no Homing. A task that needs the why, who or what was agreed starts with `context`.

## Always

- Never move or delete the user's files. Moving means writing into Homing; the user decides when a file goes.
- Credentials, keys and personal details nobody needs stay out of Homing.
- Everything goes on the user's private side unless they say otherwise.
